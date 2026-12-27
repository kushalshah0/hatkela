import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Desktop from './desktop.js';
import {settings} from './settings.js';

const UPDATE_MS = 1500;
const AFTER_PRESS_MS = 300; // Players need a moment to change

/** Lets the phone app control this computer while its remote is open. */
export class Remote {
    /** `onProblem` gets a text for the user. */
    constructor(application, onProblem) {
        this._onProblem = onProblem;
        this._bell = new Desktop.Bell(application, () => this._send({ringing: this._bell.ringing}));
        this._music = new Desktop.Music();
    }

    /** What the phone says. */
    onLine(link, line) {
        if (line === 'remote open') {
            this.close();
            if (settings.remote) {
                this._link = link;
                this._welcome();
            } else {
                link.send({refused: true});
            }
        } else if (link === this._link) {
            if (line === 'remote close')
                this.close();
            else
                this._do(line).catch(logError);
        }
    }

    close() {
        this._link = null;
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
        this._link?.send(message);
    }

    /** Tells the phone what plays, when that changed. */
    async _update() {
        if (this._updating)
            return;
        this._updating = true;
        try {
            const [{title, artist, playing, cover}, volume] = await Promise.all([
                this._music.read(), Desktop.getVolume().catch(() => 0)]);
            if (!this._link)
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
