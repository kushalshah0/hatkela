// Pretends to be PalmDeck's app on the phone, see phone/src/Server.java.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {readLines} from '../src/adb.js';

export class FakePhone {
    constructor(certificate) {
        this.asked = []; // What the computer asked for, as [what, details]
        this.said = []; // Other messages
        this.files = {}; // What it saved
        this.answers = {
            status: () => ({battery: {level: 64, charging: false}, storage: {total: 200e9, free: 50e9}, volume: {level: 3, max: 15}, silent: false}),
            notifications: () => [], outbox: () => [], call: () => ({state: 'idle', number: ''}),
        };
        this.shared = {}; // Number to text
        this.taken = [];
        this.refused = 0;
        this._service = new Gio.SocketService();
        [, {port: this.port}] = this._service.add_address(Gio.InetSocketAddress.new_from_string('127.0.0.1', 0), Gio.SocketType.STREAM,
            Gio.SocketProtocol.TCP, null);
        this._service.connect('incoming', (_service, connection) => {
            this._serve(connection, certificate).catch(() => this.refused++);
            return true;
        });
        this._service.start();
    }

    get isLinked() {
        return Boolean(this._control);
    }

    say(message) {
        const text = typeof message === 'string' ? message : JSON.stringify(message);
        this._control.get_output_stream().write_all(new TextEncoder().encode(`${text}\n`), null);
    }

    event(event) {
        this.say({event});
    }

    leave() {
        const control = this._control;
        this._control = null;
        control.base_io_stream.close(null);
    }

    /** In the middle of a file. */
    hangUp() {
        this._giving.base_io_stream.close(null);
    }

    async _serve(connection, certificate) {
        const tls = Gio.TlsServerConnection.new(connection, certificate);
        let hello = null;
        let rest = null;
        await readLines(tls.get_input_stream(), lines => {
            for (const line of lines) {
                if (!hello) {
                    hello = JSON.parse(line);
                    if (hello.secret !== 'secret1') {
                        this.refused++;
                        tls.get_output_stream().write_all('{"unknown":true}\n', null);
                        tls.close(null);
                        return;
                    }
                    if (hello.get) {
                        this._giving = tls;
                        tls.get_output_stream().write_all(this.shared[hello.get], null);
                    } else if ('put' in hello) {
                        rest = '';
                    } else {
                        this._control = tls;
                        this.say({hello: {name: 'Asha’s phone', sdk: 36, version: 99, address: ''}});
                    }
                } else if (hello.get) {
                    this.taken.push(`${hello.get} ${line}`);
                    delete this.shared[hello.get];
                } else if (rest !== null) {
                    this.files[hello.put] = `${line}\n`;
                    tls.get_output_stream().write_all('{"saved":true}\n', null);
                } else {
                    this._heard(JSON.parse(line));
                }
            }
        });
    }

    _heard({id, do: what, ...details}) {
        if (!what) {
            this.said.push(details);
            return;
        }
        this.asked.push([what, details]);
        try {
            this.say({id, result: this.answers[what]?.(details) ?? null});
        } catch (error) {
            this.say({id, error: error.message});
        }
    }
}
