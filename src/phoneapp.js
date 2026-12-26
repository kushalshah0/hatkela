import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Adb from './adb.js';
import {CACHE_DIR, PHONE_APP} from './config.js';

const downloadsDir = () =>
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir();
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);

/** PalmDeck's own app on the phone. It is optional: everything else works without it. */
export class PhoneApp {
    /** `page` has onFiles(paths), onText(text), onRemote(phone) and onProblem(text). */
    constructor(page) {
        this._page = page;
    }

    /** Listens to the app on this phone, if it is there, and keeps it up to date. */
    async watch(phone) {
        if (phone?.serial === this._phone?.serial && phone?.id === this._phone?.id)
            return;
        this._log?.stop();
        this._log = null;
        this._phone = phone;
        if (!phone)
            return;
        try {
            const version = await Adb.phoneAppVersion(phone.serial);
            if (!version || phone !== this._phone)
                return;
            if (version < Number(read(PHONE_APP.version))) {
                await Adb.installApp(phone.serial, PHONE_APP.file);
                await Adb.setUpPhoneApp(phone.serial); // It may do more now
            }
            if (phone === this._phone)
                this._follow(phone);
        } catch (error) {
            logError(error);
        }
    }

    _follow(phone) {
        this._log?.stop();
        this._log = Adb.followPhoneApp(phone.serial, what => {
            if (what === 'remote')
                this._page.onRemote(phone);
            else
                this._fetch();
        });
        this._fetch(); // What was shared while this computer was away
    }

    /** Puts the app on the phone, or repairs it, and opens it there. */
    async add() {
        const phone = this._phone;
        await Adb.installApp(phone.serial, PHONE_APP.file);
        await Adb.setUpPhoneApp(phone.serial);
        if (phone !== this._phone)
            return;
        this._follow(phone);
        await Adb.openPhoneApp(phone.serial);
    }

    /** Greets the app and takes everything it has. */
    async _fetch() {
        this._again = true;
        if (this._fetching)
            return;
        this._fetching = true;
        try {
            while (this._again && this._phone) {
                this._again = false;
                await this._take(this._phone);
            }
        } catch (error) {
            logError(error); // It stays on the phone until the next time
        } finally {
            this._fetching = false;
        }
    }

    /** Slower than all the rest, so nothing waits for it. */
    async _greet(phone) {
        if (this._greeting)
            return;
        this._greeting = true;
        try {
            await Adb.greetPhoneApp(phone.serial, GLib.get_host_name(), phone.serial !== phone.id);
        } catch (error) {
            logError(error);
        }
        this._greeting = false;
    }

    async _take(phone) {
        this._greet(phone);
        const items = await Adb.listOutbox(phone.serial);
        const files = [];
        try {
            for (const item of items) {
                if (item.isText) {
                    GLib.mkdir_with_parents(CACHE_DIR, 0o700);
                    const path = `${CACHE_DIR}/shared-text`;
                    await Adb.takeFromOutbox(phone.serial, item, path);
                    this._page.onText(read(path));
                    GLib.unlink(path);
                } else {
                    // Only gets its name when it is complete.
                    const part = Adb.freePath(downloadsDir(), `${item.name}.part`);
                    await Adb.takeFromOutbox(phone.serial, item, part);
                    const path = Adb.freePath(downloadsDir(), item.name);
                    Gio.File.new_for_path(part).move(Gio.File.new_for_path(path), 0, null, null);
                    files.push(path);
                }
            }
        } catch (error) {
            this._page.onProblem('Couldn’t get everything your phone shared');
            throw error;
        } finally {
            if (files.length)
                this._page.onFiles(files);
        }
    }
}
