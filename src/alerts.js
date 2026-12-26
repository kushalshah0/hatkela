import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Adb from './adb.js';
import {pausePlayers, resumePlayers} from './desktop.js';
import {numberKey} from './parse.js';
import {askReply} from './reply.js';
import {settings} from './settings.js';

const SETTLE_MS = 700; // Several notifications often arrive together
const RINGING_SECONDS = 2;
const TALKING_SECONDS = 4;
const MANY = 5; // From here, one message for all of them
const LOW = 20;
const BUTTONS = 3; // More don't fit in GNOME's notifications
const ANSWERED_MS = 8000; // Apps show your own answer as if it were new

const wait = seconds => new Promise(resolve =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, seconds * 1000, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));

/**
 * Shows the phone's notifications, calls and battery on this computer's
 * desktop. The phone tells when something happens, so nothing is polled.
 */
export class Alerts {
    /** `page` has serial(), readNotifications(), readStatus(), isWatched(), app(id) and openApp(id). */
    constructor(application, page) {
        this._application = application;
        this._page = page;
        this._pressed = new Map();

        const open = new Gio.SimpleAction({name: 'open-app', parameter_type: new GLib.VariantType('s')});
        open.connect('activate', (_action, id) => page.openApp(id.unpack()));
        application.add_action(open);
        const call = new Gio.SimpleAction({name: 'call', parameter_type: new GLib.VariantType('s')});
        call.connect('activate', (_action, answer) => this._answer(answer.unpack()));
        application.add_action(call);
        const press = new Gio.SimpleAction({name: 'press', parameter_type: new GLib.VariantType('s')});
        press.connect('activate', (_action, button) => this.press(JSON.parse(button.unpack())).catch(logError));
        application.add_action(press);
    }

    /** Listens to this phone, or to none. */
    watch(phone) {
        if (phone?.serial === this._phone?.serial && phone?.id === this._phone?.id)
            return;
        this._log?.stop();
        this._log = null;
        if (phone && phone.id !== this._lastId) {
            this._lastId = phone.id;
            this._seen = null;
            this._low = this._full = undefined;
            this._contacts = null;
        }
        this._phone = phone;
        if (phone) {
            this._log = Adb.followEvents(phone.serial, event => this._onEvent(event));
            this._readContacts(phone);
        }
    }

    /** Turned off: what arrives until it is on again is not shown later. */
    stop() {
        this.watch(null);
        this._lastId = null;
    }

    async _readContacts(phone) {
        try {
            const contacts = await Adb.getContacts(phone.serial);
            if (phone === this._phone)
                this._contacts = contacts;
        } catch {
            // Calls then show the number.
        }
    }

    _onEvent(event) {
        if (event === 'battery')
            this._page.readStatus();
        else if (event === 'call')
            this._watchCall().catch(logError);
        else if (!this._reading)
            this._reading = wait(SETTLE_MS / 1000).then(() => {
                this._reading = null;
                this._page.readNotifications();
            });
    }

    /** Shows what is new since the last time. */
    notifications(list) {
        if (!this._phone)
            return;
        const seen = this._seen;
        this._seen = new Map(list.map(({key, time, title, text}) => [key, `${time}\n${title}\n${text}`]));
        if (!seen)
            return; // Those were there before PalmDeck
        for (const key of seen.keys()) {
            if (!this._seen.has(key))
                this._application.withdraw_notification(key);
        }
        const fresh = list.filter(({key, quiet, once}) =>
            !quiet && !(Date.now() - this._pressed.get(key) < ANSWERED_MS) && seen.get(key) !== this._seen.get(key) && !(once && seen.has(key)));
        if (!fresh.length || this._page.isWatched())
            return;
        if (fresh.length >= MANY) {
            this._notify('many', `${fresh.length} new notifications`, `On ${this._phone.name}`);
            return;
        }
        for (const {key, app, title, text, buttons} of fresh.reverse()) {
            const {name, icon} = this._page.app(app);
            this._notify(key, title || name, title ? `${text}\n${name}`.trim() : text, {
                icon, open: app,
                buttons: buttons.slice(0, BUTTONS).map(button =>
                    [button.label, 'app.press', JSON.stringify({...button, title, text, name})]),
            });
        }
    }

    /** Presses a button of a notification on the phone. Asks for the answer first if it needs one. */
    async press({isReply, title, text, name, ...button}) {
        const serial = this._page.serial();
        const send = async answer => {
            this._pressed.set(button.key, Date.now());
            await Adb.pressButton(serial, button, answer);
            this._pressed.set(button.key, Date.now());
        };
        if (isReply)
            return askReply(this._application, {title, text}, name, send);
        return send();
    }

    battery(battery) {
        if (!this._phone || !battery)
            return;
        const {level, charging} = battery;
        const low = level <= LOW && !charging;
        if (low && !this._low) {
            this._notify('battery', `${this._phone.name}: battery low`, `${level}% left. Time to charge it.`);
            this._low = true;
        } else if (charging || level > LOW + 5) {
            if (this._low)
                this._application.withdraw_notification('battery');
            this._low = false;
        }
        const full = level === 100 && charging;
        if (full && this._full === false)
            this._notify('battery', `${this._phone.name}: fully charged`, 'You can unplug it now.');
        // Near 100% it can go up and down, so only unplugging starts over.
        this._full = full || Boolean(this._full && charging);
    }

    async _watchCall() {
        if (this._calling)
            return;
        this._calling = true;
        const phone = this._phone;
        let shown = false;
        try {
            // The phone can announce a call just before it reports the ringing.
            for (let tries = 0; phone && phone === this._phone && tries < 3; tries++) {
                const {state, number} = await Adb.getCall(phone.serial);
                if (state !== 'idle')
                    this._pauseMusic(phone).catch(logError);
                if (state === 'ringing') {
                    if (!shown) {
                        const name = number && this._contacts?.get(numberKey(number));
                        this._notify('call', `${name || number || 'Unknown number'} is calling`,
                            name ? `${number} · ${phone.name}` : phone.name, {
                                urgent: true, buttons: [['Silence', 'app.call', 'silence'], ['Decline', 'app.call', 'decline']],
                            });
                    }
                    shown = true;
                    tries = 0;
                } else if (shown || state === 'active') {
                    break;
                }
                await wait(shown ? RINGING_SECONDS : 1);
            }
        } finally {
            this._calling = false;
            if (shown) {
                this._application.withdraw_notification('call');
                this._readContacts(phone); // In case the caller gets saved
            }
        }
    }

    /** Pauses what plays on this computer until the call is over. */
    async _pauseMusic(phone) {
        if (this._pausing || !settings.pauseMusic)
            return;
        this._pausing = true;
        try {
            const paused = await pausePlayers();
            if (!paused.length)
                return;
            do
                await wait(TALKING_SECONDS);
            while (phone === this._phone && (await Adb.getCall(phone.serial)).state !== 'idle');
            if (phone === this._phone)
                await resumePlayers(paused);
        } finally {
            this._pausing = false;
        }
    }

    async _answer(answer) {
        try {
            await (answer === 'decline' ? Adb.declineCall : Adb.silenceCall)(this._phone.serial);
        } catch (error) {
            logError(error);
        }
    }

    _notify(id, title, body, {icon = null, open = null, urgent = false, buttons = []} = {}) {
        const notification = Gio.Notification.new(title);
        notification.set_body(body);
        if (icon)
            notification.set_icon(new Gio.FileIcon({file: Gio.File.new_for_path(icon)}));
        if (open)
            notification.set_default_action_and_target('app.open-app', GLib.Variant.new_string(open));
        if (urgent)
            notification.set_priority(Gio.NotificationPriority.URGENT);
        for (const [label, action, target] of buttons)
            notification.add_button_with_target(label, action, GLib.Variant.new_string(target));
        this._application.send_notification(id, notification);
    }
}
