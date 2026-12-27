import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Adb from './adb.js';
import {CACHE_DIR, PHONE_APP} from './config.js';
import {save, settings} from './settings.js';

const downloadsDir = () =>
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir();
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);

/** PalmDeck's own app on the phone: installs it and gets what is shared there. */
export class PhoneApp {
    /** `page` has onPaired(id), onFiles(paths), onText(text), onCopy(text) and onProblem(text). */
    constructor(page) {
        this._page = page;
        this._checked = new Map();
    }

    /**
     * For a phone that adb sees but that isn't linked: updates the app if it is
     * there, and pairs with it.
     */
    async check(phone) {
        if (this._checked.get(phone.id) === phone.serial)
            return;
        this._checked.set(phone.id, phone.serial);
        try {
            if (await Adb.phoneAppVersion(phone.serial))
                await this.add(phone);
        } catch (error) {
            logError(error);
        }
    }

    forget(id) {
        this._checked.delete(id);
    }

    /** Puts the app on the phone, or updates it, and pairs with it. */
    async add(phone) {
        const {serial, id, name, sdk} = phone;
        if (await Adb.phoneAppVersion(serial) !== Number(read(PHONE_APP.version)))
            await Adb.installApp(serial, PHONE_APP.file);
        await Adb.setUpPhoneApp(serial);
        settings.computer ??= GLib.uuid_string_random();
        settings.phones[id] = {...await Adb.pairPhoneApp(serial, settings.computer, GLib.get_host_name()), name, sdk};
        save();
        this._page.onPaired(id);
    }

    /** Updates the app on a linked phone, if this PalmDeck brings a newer one. */
    async update(phone) {
        if (phone.link.hello.version >= Number(read(PHONE_APP.version)) || this._updating)
            return;
        this._updating = true;
        try {
            await Adb.installApp(phone.serial, PHONE_APP.file);
            await Adb.setUpPhoneApp(phone.serial); // It may do more now
        } catch (error) {
            logError(error);
        } finally {
            this._updating = false;
        }
    }

    /** Takes everything that was shared on the phone. */
    async fetch(link) {
        this._again = true;
        if (this._fetching)
            return;
        this._fetching = true;
        try {
            while (this._again) {
                this._again = false;
                await this._take(link);
            }
        } catch (error) {
            logError(error); // It stays on the phone until the next time
        } finally {
            this._fetching = false;
        }
    }

    async _take(link) {
        const files = [];
        try {
            for (const item of await link.getOutbox()) {
                if (item.kind !== 'f') {
                    GLib.mkdir_with_parents(CACHE_DIR, 0o700);
                    const path = `${CACHE_DIR}/shared-text`;
                    await link.take(item, path);
                    const text = read(path);
                    GLib.unlink(path);
                    if (item.kind === 'c')
                        this._page.onCopy(text);
                    else
                        this._page.onText(text);
                } else {
                    const name = item.name.replaceAll('/', '_').replace(/^\.+/, '') || 'file';
                    // Only gets its name when it is complete.
                    const part = Adb.freePath(downloadsDir(), `${name}.part`);
                    await link.take(item, part);
                    const path = Adb.freePath(downloadsDir(), name);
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
