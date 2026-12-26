import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {run} from './adb.js';
import {ADB, CACHE_DIR, SCRCPY} from './config.js';
import {parseApps, scrcpyArgs} from './parse.js';

const MAX_APP_WINDOWS = 2;

const cachePath = id => `${CACHE_DIR}/apps-${id.replace(/[^\w.-]/g, '_')}.json`;

export function cachedApps(id) {
    try {
        return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(cachePath(id))[1]));
    } catch {
        return null;
    }
}

export async function loadApps(phone) {
    const apps = parseApps(await run(
        ['env', `ADB=${ADB}`, SCRCPY, `--serial=${phone.serial}`, '--list-apps']));
    if (!apps.length)
        throw new Error('The phone returned no apps');
    GLib.mkdir_with_parents(CACHE_DIR, 0o700);
    GLib.file_set_contents(cachePath(phone.id), JSON.stringify(apps));
    return apps;
}

/** Keeps track of the open phone windows. */
export class Windows {
    constructor() {
        this._open = new Map();
    }

    /** Opens the phone screen, or one app. Resolves when the window closes. */
    async open(phone, {app = null, quality, screenOff}) {
        const key = `${phone.id}/${app?.id ?? ''}`;
        if (this._open.has(key))
            throw new Error(`${app?.name ?? phone.name} is already open`);
        const mine = [...this._open.values()].filter(window => window.phone === phone.id);
        if (app && mine.filter(window => window.app).length >= MAX_APP_WINDOWS)
            throw new Error(`Close an app first: only ${MAX_APP_WINDOWS} can be open at once`);

        GLib.mkdir_with_parents(CACHE_DIR, 0o700);
        const log = `${CACHE_DIR}/scrcpy-${GLib.uuid_string_random()}.log`;
        // Logging to a file, not a pipe, lets windows outlive this app.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_MERGE});
        launcher.set_stdout_file_path(log);
        launcher.setenv('ADB', ADB, true);

        // Every window would play the same phone sound, so only one gets it.
        const audio = !mine.some(window => window.audio);
        try {
            const process = launcher.spawnv([SCRCPY, ...scrcpyArgs({
                serial: phone.serial,
                title: app?.name ?? phone.name,
                app: app?.id,
                quality,
                screenOff,
                audio,
            })]);
            this._open.set(key, {phone: phone.id, app: Boolean(app), audio});
            await process.wait_check_async(null);
        } catch (error) {
            throw new Error(lastError(log) ?? error.message);
        } finally {
            this._open.delete(key);
            GLib.unlink(log);
        }
    }
}

function lastError(log) {
    try {
        const text = new TextDecoder().decode(GLib.file_get_contents(log)[1]);
        return text.split('\n').filter(line => line.startsWith('ERROR: '))
            .at(-1)?.slice(7) ?? null;
    } catch {
        return null;
    }
}
