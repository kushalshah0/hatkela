import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {run} from './adb.js';
import {APP_NAME, WEBCAM} from './config.js';

const VIRTUAL = '/sys/devices/virtual/video4linux';

/** A virtual camera we may write to, such as "/dev/video2". */
function findDevice() {
    try {
        for (const info of Gio.File.new_for_path(VIRTUAL)
            .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)) {
            const device = `/dev/${info.get_name()}`;
            if (Gio.File.new_for_path(device).query_info('access::can-write', 0, null)
                .get_attribute_boolean('access::can-write'))
                return device;
        }
    } catch {
        // The driver is not on.
    }
    return null;
}

/**
 * The virtual camera that video call apps see. Its driver comes with Ubuntu but
 * is off after each start of the computer; turning it on needs the password.
 */
export async function webcamDevice() {
    const ready = WEBCAM ?? findDevice();
    if (ready)
        return ready;
    try {
        await run(['pkexec', 'modprobe', 'v4l2loopback', 'exclusive_caps=1', `card_label=${APP_NAME}`]);
    } catch (error) {
        if (/not authorized|dismissed/i.test(error.message))
            throw new Error('the camera driver needs your password');
        logError(error);
        throw new Error('this computer has no virtual camera driver (v4l2loopback)');
    }
    for (let i = 0; i < 20; i++) { // Access is given a moment later
        const device = findDevice();
        if (device)
            return device;
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    throw new Error('the virtual camera did not start');
}
