import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {onPhone, run} from './adb.js';
import {ADB, CACHE_DIR, SCRCPY} from './config.js';
import {parseApps, recordArgs, scrcpyArgs, webcamArgs} from './parse.js';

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
    const apps = parseApps(await onPhone(phone.serial, serial => run(
        ['env', `ADB=${ADB}`, SCRCPY, `--serial=${serial}`, '--list-apps'])));
    if (!apps.length)
        throw new Error('The phone returned no apps');
    GLib.mkdir_with_parents(CACHE_DIR, 0o700);
    GLib.file_set_contents(cachePath(phone.id), JSON.stringify(apps));
    return apps;
}

/**
 * Starts scrcpy. `done` settles when it ends, with its own error message.
 * Two that start at the same moment can get in each other's way on the phone,
 * so one that never got through is started once more.
 */
function start(args, env = {}) {
    const job = {};
    const attempt = async retry => {
        GLib.mkdir_with_parents(CACHE_DIR, 0o700);
        const log = `${CACHE_DIR}/scrcpy-${GLib.uuid_string_random()}.log`;
        // Logging to a file, not a pipe, lets windows outlive this app.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_MERGE});
        launcher.set_stdout_file_path(log);
        for (const [name, value] of Object.entries({ADB, ...env}))
            launcher.setenv(name, value, true);
        job.process = launcher.spawnv([SCRCPY, ...args]);
        try {
            await job.process.wait_check_async(null);
        } catch (error) {
            const message = lastError(log) ?? error.message;
            if (!retry || job.stopped || message !== 'Server connection failed')
                throw new Error(message);
            await attempt(false);
        } finally {
            GLib.unlink(log);
        }
    };
    job.done = attempt(true);
    return job;
}

/** A scrcpy without a window that runs until it is stopped. */
class Background {
    constructor(args, env) {
        this._job = start(args, env);
        this.done = this._job.done;
    }

    /** Lets scrcpy finish properly; `done` settles once it has. */
    stop() {
        this._job.stopped = true;
        this._job.process.send_signal(2); // SIGINT
    }
}

export class Webcam extends Background {
    /** `microphone` is where the phone's microphone is played into, or null. */
    constructor(phone, device, camera, microphone) {
        super(webcamArgs({serial: phone.serial, device, camera, microphone: Boolean(microphone)}),
            microphone ? {SDL_AUDIO_DRIVER: 'pipewire', PIPEWIRE_NODE: microphone.input} : {});
    }
}

/** Records the phone's screen and sound into a video in the Videos folder. */
export class Recording extends Background {
    constructor(phone, quality) {
        const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ??
            GLib.get_home_dir();
        const time = GLib.DateTime.new_now_local().format('%Y-%m-%d %H-%M-%S');
        const path = `${dir}/Phone ${time}.mp4`;
        super(recordArgs({serial: phone.serial, sdk: phone.sdk, quality, path}));
        this.path = path;
    }

    /** Whether any video is saved yet: the phone needs seconds to start. */
    get started() {
        try {
            return Gio.File.new_for_path(this.path).query_info('standard::size', 0, null).get_size() > 0;
        } catch {
            return false;
        }
    }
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

        // Every window would play the same phone sound, so only one gets it.
        const audio = !mine.some(window => window.audio);
        try {
            const {done} = start(scrcpyArgs({
                serial: phone.serial,
                title: app?.name ?? phone.name,
                app: app?.id,
                quality,
                screenOff,
                audio,
            }));
            this._open.set(key, {phone: phone.id, app: Boolean(app), audio});
            await done;
        } finally {
            this._open.delete(key);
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
