import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ADB} from './config.js';
import {
    networkPrefix, parseBattery, parseDevices, parseServices, parseSilent, parseStorage,
    parseVolume, takeMessages,
} from './parse.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_check_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');

/** Runs a command and returns its output, or throws with what it printed. */
export async function run(argv, input = null) {
    const process = Gio.Subprocess.new(argv,
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
        Gio.SubprocessFlags.STDERR_MERGE);
    const [output] = await process.communicate_utf8_async(input, null);
    if (!process.get_successful())
        throw new Error(output.trim() || `${GLib.path_get_basename(argv[0])} failed`);
    return output;
}

const adb = (...args) => run([ADB, ...args]);
const shell = (serial, command) => adb('-s', serial, 'shell', command);

/**
 * All adb programs share one background server. Ubuntu's older adb leaves one
 * that can't find phones on Wi-Fi, so replace that one with ours.
 */
export async function ensureServer() {
    const discovery = await adb('mdns', 'check').catch(() => '');
    if (discovery.includes('mdns daemon version'))
        return;
    await adb('kill-server');
    await adb('start-server');
}

/** Calls back with the device list each time a phone comes or goes. */
export class DeviceTracker {
    constructor(onDevices, onError) {
        this._process = Gio.Subprocess.new([ADB, 'track-devices'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        this._read(onDevices).catch(error => {
            if (!this._stopped)
                onError(error);
        });
    }

    async _read(onDevices) {
        const stream = this._process.get_stdout_pipe();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
            const bytes = await stream.read_bytes_async(4096, GLib.PRIORITY_DEFAULT, null);
            if (bytes.get_size() === 0)
                throw new Error('Lost the connection to adb');
            const {messages, rest} = takeMessages(buffer + decoder.decode(bytes.toArray()));
            buffer = rest;
            if (messages.length)
                onDevices(parseDevices(messages.at(-1)));
        }
    }

    stop() {
        this._stopped = true;
        this._process.force_exit();
    }
}

export async function getInfo(serial) {
    const output = await shell(serial,
        'getprop ro.serialno; getprop ro.product.model; getprop ro.build.version.sdk; settings get global device_name');
    const [id, model, sdk, name] = output.split('\n').map(line => line.trim());
    return {
        serial,
        id: id || serial,
        name: name && name !== 'null' ? name : model || serial,
        sdk: Number(sdk),
    };
}

/** Battery, storage, media volume and Do Not Disturb. Each is null if the phone can't say. */
export async function getStatus(serial) {
    const output = await shell(serial,
        'dumpsys battery; df -k /sdcard; cmd media_session volume --stream 3 --get; echo zen=$(settings get global zen_mode)');
    return {
        battery: parseBattery(output),
        storage: parseStorage(output),
        volume: parseVolume(output),
        silent: parseSilent(output),
    };
}

export async function setVolume(serial, level) {
    await shell(serial, `cmd media_session volume --stream 3 --set ${level}`);
}

export async function setSilent(serial, silent) {
    await shell(serial, `cmd notification set_dnd ${silent ? 'on' : 'off'}`);
}

/**
 * Rings with a one-second timer in the phone's clock app: it uses the alarm
 * sound, so it is heard even when the phone is on silent.
 */
export async function setRinging(serial, ringing) {
    const extra = 'android.intent.extra.alarm';
    const output = await shell(serial, ringing
        ? `am start -a android.intent.action.SET_TIMER --ei ${extra}.LENGTH 1 --ez ${extra}.SKIP_UI true --es ${extra}.MESSAGE Hatkela`
        : 'am start -a android.intent.action.DISMISS_TIMER');
    if (output.includes('Error'))
        throw new Error('The phone’s clock app did not answer');
}

export async function sendFile(serial, path) {
    await adb('-s', serial, 'push', path, '/sdcard/Download/');
}

export async function takeScreenshot(serial) {
    const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
        GLib.get_home_dir();
    const time = GLib.DateTime.new_now_local().format('%Y-%m-%d %H-%M-%S');
    const path = `${dir}/Phone ${time}.png`;
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_SILENCE});
    launcher.set_stdout_file_path(path);
    try {
        await launcher.spawnv([ADB, '-s', serial, 'exec-out', 'screencap', '-p'])
            .wait_check_async(null);
    } catch {
        GLib.unlink(path);
        throw new Error('The phone did not send a screenshot');
    }
    return path;
}

/** Start of this computer's address on its main network, such as "192.168.1.". */
export function localPrefix() {
    try {
        // Connecting a UDP socket sends nothing; it only picks the network.
        const socket = Gio.Socket.new(Gio.SocketFamily.IPV4,
            Gio.SocketType.DATAGRAM, Gio.SocketProtocol.UDP);
        socket.connect(Gio.InetSocketAddress.new_from_string('192.0.2.1', 9), null);
        const ip = socket.get_local_address().address.to_string();
        socket.close();
        return networkPrefix(ip);
    } catch {
        return ''; // Offline: the full IP has to be typed.
    }
}

/** Address of a phone showing its pairing code on this network, if any. */
export async function findPairing() {
    return parseServices(await adb('mdns', 'services'))
        .find(service => service.type === '_adb-tls-pairing')?.address ?? null;
}

export async function pair(address, code) {
    // The code goes through stdin so other users can't see it in `ps`.
    const output = await run([ADB, 'pair', address], `${code}\n`);
    if (!output.includes('Successfully paired'))
        throw new Error(output.trim());
}

/** Paired phones with wireless debugging on: their adb serial and address. */
export async function findWireless() {
    return parseServices(await adb('mdns', 'services'))
        .filter(service => service.type === '_adb-tls-connect')
        .map(({name, type, address}) => ({serial: `${name}.${type}._tcp`, address}));
}

/**
 * adb connects to phones it finds by itself, but gives up if the phone refuses
 * the first time, as it often does just after pairing or reconnecting.
 */
export async function connect(addresses) {
    await Promise.allSettled(addresses.map(address => adb('connect', address)));
}
