import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {APP_ID, APP_NAME, ROOT} from './config.js';

const PROGRAM = `${ROOT}/palmdeck`;
const autostart = `${GLib.get_user_config_dir()}/autostart/${APP_ID}.desktop`;

export const opensAtLogin = () => GLib.file_test(autostart, GLib.FileTest.EXISTS);

/** Opens PalmDeck when you log in, without its window. */
export function openAtLogin(on) {
    if (!on) {
        GLib.unlink(autostart);
        return;
    }
    GLib.mkdir_with_parents(GLib.path_get_dirname(autostart), 0o700);
    GLib.file_set_contents(autostart, `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=Waits for your phone in the background
Exec="${PROGRAM}" --hidden
Icon=${APP_ID}
`);
}

function newest() {
    let time = 0;
    for (const file of Gio.File.new_for_path(`${ROOT}/src`).enumerate_children('time::modified', 0, null))
        time = Math.max(time, file.get_attribute_uint64('time::modified'));
    return time;
}

let started = newest();

/** Whether PalmDeck was updated while it was running. Says so once. */
export function wasUpdated() {
    try {
        const now = newest();
        const isNew = now !== started;
        started = now;
        return isNew;
    } catch {
        return false; // In the middle of an update
    }
}

/** Opens PalmDeck again once this one has quit. */
export function openAgain() {
    Gio.Subprocess.new(['setsid', 'sh', '-c', 'sleep 1; exec "$0"', PROGRAM], Gio.SubprocessFlags.NONE);
}
