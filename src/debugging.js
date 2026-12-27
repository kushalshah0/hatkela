import GLib from 'gi://GLib';

const IDLE_SECONDS = 180;
const CHECK_SECONDS = 30;
const TRIES = 30; // Twice a second

/** The serial of a phone with the app: debugging is only turned on when it is used. */
const PREFIX = 'palmdeck:';
export const serialOf = id => PREFIX + id;

/**
 * Turns wireless debugging on while something needs it, and off a few minutes
 * after. adb.js asks for it with start() and says when it is done with finish().
 */
export class Debugging {
    /**
     * `page` has link(id), find(id), which gives the adb serial of a phone that
     * is there, look(), which searches the Wi-Fi for it, and onTurning().
     */
    constructor(page) {
        this._page = page;
        this._phones = new Map();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, CHECK_SECONDS, () => {
            this._check();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _of(id) {
        if (!this._phones.has(id))
            this._phones.set(id, {users: 0, last: 0, isOn: false, turning: null});
        return this._phones.get(id);
    }

    /** It may be on from before: the phone app knows whether it may be turned off. */
    watch(id) {
        const phone = this._of(id);
        phone.isOn = true;
        phone.last = GLib.get_monotonic_time();
    }

    /** Gives the serial that adb can use now. */
    async start(serial) {
        if (!serial.startsWith(PREFIX))
            return serial;
        const id = serial.slice(PREFIX.length);
        const phone = this._of(id);
        phone.users++;
        phone.isOn = true;
        try {
            const real = this._page.find(id);
            if (real)
                return real;
            phone.turning ??= this._turnOn(id).finally(() => (phone.turning = null));
            return await phone.turning;
        } catch (error) {
            this.finish(serial);
            throw error;
        }
    }

    finish(serial) {
        if (!serial.startsWith(PREFIX))
            return;
        const phone = this._of(serial.slice(PREFIX.length));
        phone.users--;
        phone.last = GLib.get_monotonic_time();
    }

    async _turnOn(id) {
        this._page.onTurning();
        await this._page.link(id).ask('debug', {on: true});
        for (let i = 0; i < TRIES; i++) {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            const serial = this._page.find(id);
            if (serial)
                return serial;
            if (i % 4 === 1)
                this._page.look();
        }
        throw new Error('The phone’s wireless debugging didn’t start');
    }

    _check() {
        for (const [id, phone] of this._phones) {
            if (!phone.isOn || phone.users || GLib.get_monotonic_time() - phone.last < IDLE_SECONDS * 1e6)
                continue;
            phone.isOn = false;
            this._page.link(id)?.ask('debug', {on: false}).catch(() => {}); // It does so itself when we are gone
        }
    }

    stop() {
        GLib.source_remove(this._timer);
    }
}
