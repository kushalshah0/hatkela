import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {closeRemote, openRemote, readLines} from './adb.js';
import * as Desktop from './desktop.js';
import {settings} from './settings.js';

const UPDATE_MS = 1500;
const AFTER_PRESS_MS = 300; // Players need a moment to change

Gio._promisify(Gio.SocketClient.prototype, 'connect_async');

/**
 * Lets the phone app control this computer while its remote is open. The
 * phone's app asks for it in its log, then we connect to it over adb.
 */
export class Remote {
    /** `onProblem` gets a text for the user. */
    constructor(application, onProblem) {
        this._onProblem = onProblem;
        this._bell = new Desktop.Bell(application, () => this._send({ringing: this._bell.ringing}));
        this._music = new Desktop.Music();
    }

    /** The phone's remote is open. */
    async open(phone) {
        if (this._phone)
            return; // The phone asks until it is connected
        this._phone = phone;
        try {
            const {path, secret} = await openRemote(phone.serial);
            const client = new Gio.SocketClient();
            this._connection = await client.connect_async(Gio.UnixSocketAddress.new(path), null);
            let known = false;
            await readLines(this._connection.get_input_stream(), lines => {
                for (const line of lines) {
                    if (known) {
                        this._do(line).catch(logError);
                    } else if (line === secret) {
                        known = true;
                        this._welcome();
                    } else {
                        throw new Error('Something else on the phone answered');
                    }
                }
            });
        } catch (error) {
            if (this._connection) // Else the phone just closed it, or asks again
                logError(error);
        } finally {
            this._leave();
            await closeRemote(phone.serial).catch(() => {}); // Gone with the phone
            this._phone = null;
        }
    }

    close() {
        this._connection?.close(null);
    }

    _leave() {
        this.close();
        this._connection = this._shown = null;
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._input?.then(input => input?.stop());
        this._input = null;
    }

    _welcome() {
        this._shown = {};
        this.sendCommands();
        this._send({ringing: this._bell.ringing});
        this._update();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UPDATE_MS, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    /** The phone only gets the names: what they do stays here. */
    sendCommands() {
        this._send({commands: settings.commands.map(({id, name}) => ({id, name}))});
    }

    _send(message) {
        if (!this._shown)
            return; // Not until it proved that it is our app
        try {
            this._connection?.get_output_stream().write_all(new TextEncoder().encode(`${JSON.stringify(message)}\n`), null);
        } catch {
            // Reading ends too, and cleans up.
        }
    }

    /** Tells the phone what plays, when that changed. */
    async _update() {
        if (this._updating)
            return;
        this._updating = true;
        try {
            const [{title, artist, playing, cover}, volume] = await Promise.all([
                this._music.read(), Desktop.getVolume().catch(() => 0)]);
            if (!this._shown)
                return;
            const media = {title, artist, playing, volume};
            if (JSON.stringify(media) !== this._shown.media) {
                this._shown.media = JSON.stringify(media);
                this._send({media});
            }
            const key = `${cover}\n${title}`; // Some players reuse the file
            if (key !== this._shown.cover) {
                this._shown.cover = key;
                this._send({cover: Desktop.readCover(cover)});
            }
        } catch (error) {
            logError(error);
        } finally {
            this._updating = false;
        }
    }

    /** Starts at the first touch, because GNOME shows it in the top bar. */
    _start() {
        const input = new Desktop.Input();
        return input.start().then(() => input, error => {
            logError(error);
            this._onProblem('This desktop doesn’t let the phone control the mouse. It works on GNOME.');
            return null;
        });
    }

    async _do(line) {
        const [what, ...args] = line.split(' ');
        if (what === 'media') {
            await this._music.press(args[0]);
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, AFTER_PRESS_MS, () => {
                if (this._timer)
                    this._update();
                return GLib.SOURCE_REMOVE;
            });
        } else if (what === 'volume') {
            await this._setVolume(Number(args[0]));
        } else if (what === 'ring') {
            this._bell.toggle();
        } else if (what === 'run') {
            const command = settings.commands.find(({id}) => id === args[0]);
            if (command)
                Gio.Subprocess.new(['sh', '-c', command.command], Gio.SubprocessFlags.NONE);
        } else {
            await this._control(what, args);
        }
    }

    async _control(what, args) {
        this._input ??= this._start();
        const input = await this._input;
        const numbers = args.map(Number);
        if (!input)
            return;
        if (['move', 'scroll'].includes(what) && numbers.length === 2 && numbers.every(Number.isFinite))
            input[what](...numbers);
        else if (what === 'button')
            input.button(numbers[0], numbers[1] === 1);
        else if (what === 'key')
            input.key(args[0]);
        else if (what === 'type')
            input.type(new TextDecoder().decode(GLib.base64_decode(args[0])));
    }

    /** The slider sends many: skip to the newest. */
    async _setVolume(level) {
        if (!(level >= 0 && level <= 100))
            return;
        const busy = this._volume !== undefined;
        this._volume = Math.round(level);
        if (busy)
            return;
        try {
            for (let set; set !== this._volume;) {
                set = this._volume;
                await Desktop.setVolume(set);
            }
        } finally {
            this._volume = undefined;
        }
    }
}
