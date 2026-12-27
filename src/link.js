import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readLines} from './adb.js';
import {settings} from './settings.js';

const TIMEOUT_SECONDS = 5; // For connecting
const ANSWER_SECONDS = 15;
const RETRY_SECONDS = [1, 5, 15, 30]; // The last one repeats
const PART = 1 << 18;

Gio._promisify(Gio.SocketClient.prototype, 'connect_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_bytes_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');

const line = message => new GLib.Bytes(new TextEncoder().encode(`${message}\n`));

/** Not write_all_async(), which GJS gives memory that is freed too early. */
async function write(stream, bytes) {
    for (let left = bytes; left.get_size();) {
        const written = await stream.write_bytes_async(left, GLib.PRIORITY_DEFAULT, null);
        left = left.new_from_bytes(written, left.get_size() - written);
    }
}

const later = (seconds, callback) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, seconds * 1000, () => {
    callback();
    return GLib.SOURCE_REMOVE;
});

/** Notices within about two minutes that the phone vanished. */
function notice(socket) {
    socket.set_timeout(0);
    socket.set_keepalive(true);
    for (const [option, value] of [[4, 60], [5, 15], [6, 4]]) // Seconds of silence, between tries, tries
        socket.set_option(6, option, value);
}

/**
 * The encrypted link with PalmDeck's app on a phone, see phone/src/Server.java.
 * It connects again by itself. Has the same functions as phoneOverAdb().
 */
export class PhoneLink {
    /**
     * `page` has onState(), onEvent(name), onLine(line) and forward(port), which
     * gives a port on this computer that the cable carries to the phone, or null.
     */
    constructor(id, page) {
        this.id = id;
        this.state = 'trying'; // Then 'up' or 'down'
        this.hello = null;
        this._page = page;
        this._asked = new Map();
        this._followers = new Set();
        this._number = 0;
        this._run().catch(logError);
    }

    get _known() {
        return settings.phones[this.id];
    }

    async _run() {
        for (let tries = 0; !this._stopped; tries++) {
            try {
                const {tls, socket, input} = await this._open({name: GLib.get_host_name()});
                if (this._stopped) {
                    tls.close(null);
                    return;
                }
                this._tls = tls;
                let known = false;
                await readLines(input, lines => {
                    for (const text of lines) {
                        if (!known) {
                            this.hello = JSON.parse(text).hello;
                            if (!this.hello)
                                throw new Error('The phone app doesn’t know this computer');
                            notice(socket);
                            known = true;
                            tries = 0;
                            this._queue = [];
                            this.state = 'up';
                            this._page.onState(); // Also when it was only away for a moment
                        } else {
                            this._onLine(text);
                        }
                    }
                });
            } catch (error) {
                this.problem = error.message;
            }
            this._end();
            if (this._stopped)
                return;
            // Often it is back at once, so don't say that it is gone yet.
            if (tries > 0 && this.state !== 'down') {
                this.state = 'down';
                this._page.onState();
            }
            await new Promise(resolve => {
                this._retry = resolve;
                this._retryTimer = later(RETRY_SECONDS[Math.min(tries, RETRY_SECONDS.length - 1)], () => {
                    this._retryTimer = 0;
                    resolve();
                });
            });
        }
    }

    _end() {
        this._tls?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._tls = this._queue = null;
        for (const {reject} of this._asked.values())
            reject(new Error('The phone just left'));
        this._asked.clear();
        if (this.state === 'up')
            this._page.onLine('remote close');
    }

    /** Something changed that makes it worth to try again now. */
    poke() {
        if (this._retryTimer) {
            GLib.source_remove(this._retryTimer);
            this._retryTimer = 0;
            this._retry();
        }
    }

    stop() {
        this._stopped = true;
        this.poke();
        this._end();
    }

    // --- Connecting ---

    /** Connects and says who we are and what it is for. */
    async _open(hello) {
        const {address, port, secret} = this._known;
        const ways = [async () => address && {host: address, port}, async () => {
            const forwarded = await this._page.forward(port);
            return forwarded && {host: '127.0.0.1', port: forwarded, isCable: true};
        }];
        if (this.isCable)
            ways.reverse(); // What worked the last time
        let problem = new Error('The phone is not on this network');
        for (const way of ways) {
            try {
                const place = await way();
                if (!place)
                    continue;
                const connection = await this._secure(place);
                this.isCable = Boolean(place.isCable);
                await write(connection.tls.get_output_stream(),
                    line(JSON.stringify({id: settings.computer, secret, ...hello})));
                return connection;
            } catch (error) {
                problem = error;
            }
        }
        throw problem;
    }

    async _secure({host, port}) {
        const client = new Gio.SocketClient({timeout: TIMEOUT_SECONDS, enable_proxy: false});
        const plain = await client.connect_async(Gio.InetSocketAddress.new_from_string(host, port), null);
        const tls = Gio.TlsClientConnection.new(plain, null);
        const known = Gio.TlsCertificate.new_from_pem(
            `-----BEGIN CERTIFICATE-----\n${this._known.cert.replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`, -1);
        // Only this one certificate is right, whoever signed it. With another, writing fails before anything is sent.
        tls.connect('accept-certificate', (_tls, certificate) => certificate.is_same(known));
        return {tls, socket: plain.get_socket(), input: tls.get_input_stream()};
    }

    // --- Messages ---

    _onLine(text) {
        if (!text.startsWith('{')) {
            this._page.onLine(text);
            return;
        }
        const {id, event, result, error} = JSON.parse(text);
        if (event) {
            this._page.onEvent(event);
            this._followers.forEach(follower => follower(event));
            return;
        }
        const asked = this._asked.get(id);
        this._asked.delete(id);
        if (error !== undefined)
            asked?.reject(new Error(error));
        else
            asked?.resolve(result);
    }

    send(message) {
        this._queue?.push(line(JSON.stringify(message)));
        if (!this._writing)
            this._write().catch(() => {}); // Reading ends too, and cleans up
    }

    async _write() {
        this._writing = true;
        try {
            while (this._queue?.length)
                await write(this._tls.get_output_stream(), this._queue.shift());
        } finally {
            this._writing = false;
        }
    }

    /** Asks the phone for something, and gives its answer. */
    async ask(what, details = {}) {
        if (!this._queue)
            throw new Error('The phone is not connected');
        const id = ++this._number;
        let timer;
        try {
            return await new Promise((resolve, reject) => {
                this._asked.set(id, {resolve, reject});
                timer = later(ANSWER_SECONDS, () => {
                    timer = 0;
                    this._asked.delete(id);
                    reject(new Error('The phone didn’t answer'));
                });
                this.send({...details, id, do: what});
            });
        } finally {
            if (timer)
                GLib.source_remove(timer);
        }
    }

    // --- What a phone can do ---

    getStatus() {
        return this.ask('status');
    }

    async getNotifications() {
        return (await this.ask('notifications')).sort((a, b) => b.time - a.time);
    }

    pressButton({key, number}, answer = '') {
        return this.ask('press', {key, number, answer});
    }

    setVolume(level) {
        return this.ask('volume', {level});
    }

    setSilent(on) {
        return this.ask('silent', {on});
    }

    setRinging(on) {
        return this.ask('ring', {on});
    }

    pressMediaKey(key) {
        return this.ask('media', {key});
    }

    getCall() {
        return this.ask('call');
    }

    silenceCall() {
        return this.ask('silence');
    }

    declineCall() {
        return this.ask('decline');
    }

    /** The phone already gives the name of who calls. */
    async getContacts() {
        return new Map();
    }

    /** Calls back with 'notification', 'call' or 'battery' when one changes. */
    follow(onEvent) {
        this._followers.add(onEvent);
        return {stop: () => this._followers.delete(onEvent)};
    }

    /** Android only lets apps read the clipboard while they are open, so nothing comes back by itself. */
    shareClipboard() {
        return {
            paste: text => this.ask('clipboard', {text}).catch(logError),
            stop() {},
        };
    }

    // --- Files ---

    /** What was shared on the phone and waits for this computer. */
    getOutbox() {
        return this.ask('outbox');
    }

    /** Saves one of those here. It only leaves the phone once it is complete. */
    async take({id, size}, path) {
        const {tls, socket, input} = await this._open({get: id});
        try {
            socket.set_timeout(30);
            const file = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
            try {
                for (let left = size; left > 0;) {
                    const bytes = await input.read_bytes_async(Math.min(PART, left), GLib.PRIORITY_DEFAULT, null);
                    if (!bytes.get_size())
                        throw new Error('The file arrived incomplete');
                    await write(file, bytes);
                    left -= bytes.get_size();
                }
            } finally {
                file.close(null);
            }
            await write(tls.get_output_stream(), line('done'));
        } catch (error) {
            GLib.unlink(path);
            throw error;
        } finally {
            tls.close_async(GLib.PRIORITY_DEFAULT, null, null);
        }
    }

    /** Puts a file in the phone's Downloads. */
    async sendFile(path) {
        const from = Gio.File.new_for_path(path);
        const size = from.query_info('standard::size', 0, null).get_size();
        const {tls, socket, input} = await this._open({put: GLib.path_get_basename(path), size});
        try {
            socket.set_timeout(60);
            const file = from.read(null);
            for (let left = size; left > 0;) {
                const bytes = await file.read_bytes_async(PART, GLib.PRIORITY_DEFAULT, null);
                if (!bytes.get_size())
                    throw new Error('The file changed while it was sent');
                await write(tls.get_output_stream(), bytes);
                left -= bytes.get_size();
            }
            const answer = (await input.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, null)).toArray();
            if (!new TextDecoder().decode(answer).includes('saved'))
                throw new Error('The phone couldn’t save the file');
        } finally {
            tls.close_async(GLib.PRIORITY_DEFAULT, null, null);
        }
    }
}

// --- Finding phones on the Wi-Fi ---

const AVAHI = 'org.freedesktop.Avahi';

/** Calls back with (service, address, port) for each PalmDeck app that is on this network, now or later. */
export function findPhones(onFound) {
    const bus = Gio.DBus.system;
    bus.signal_subscribe(AVAHI, `${AVAHI}.ServiceBrowser`, 'ItemNew', null, null, Gio.DBusSignalFlags.NONE,
        (_bus, _sender, _path, _interface, _signal, item) => {
            const [device, protocol, name, type, domain] = item.recursiveUnpack();
            if (type !== '_palmdeck._tcp')
                return;
            bus.call(AVAHI, '/', `${AVAHI}.Server`, 'ResolveService',
                new GLib.Variant('(iisssiu)', [device, protocol, name, type, domain, 0, 0]), null,
                Gio.DBusCallFlags.NONE, 10000, null, (_source, result) => {
                    try {
                        const found = bus.call_finish(result).recursiveUnpack();
                        onFound(name, found[7], found[8]);
                    } catch {
                        // It just left.
                    }
                });
        });
    bus.call(AVAHI, '/', `${AVAHI}.Server`, 'ServiceBrowserNew',
        new GLib.Variant('(iissu)', [-1, 0, '_palmdeck._tcp', '', 0]), null, Gio.DBusCallFlags.NONE, -1, null,
        (_source, result) => {
            try {
                bus.call_finish(result);
            } catch (error) {
                logError(error, 'Phones that change their address are not found');
            }
        });
}
