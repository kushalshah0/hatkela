import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ADB, ICON_HELPER} from './config.js';
import {
    addButtons, namePattern, networkPrefix, parseBattery, parseCall, parseContacts, parseDevices, parseEvent, parseFiles, parseFound, parseIcons,
    parseMessages, parseNotifications, parseOutbox, parsePhotos, parseRecentApps, parseServices, parseSilent, parseStorage, parseStorages,
    parseVolume, takeMessages,
} from './parse.js';

const PHONE_APP = 'io.github.kushalshah0.palmdeck';
const APP_FILES = `/sdcard/Android/data/${PHONE_APP}/files`;
const OUTBOX = `${APP_FILES}/outbox`;
const BUTTONS = '--- PalmDeck buttons ---';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_async');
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

const RETRY_SECONDS = 30;

const retryLater = () => new Promise(resolve => GLib.timeout_add_seconds(GLib.PRIORITY_LOW, RETRY_SECONDS, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

/** Calls back with the lines that arrive together, until the stream ends. */
export async function readLines(stream, onLines) {
    const decoder = new TextDecoder();
    let rest = [];
    for (;;) {
        const bytes = (await stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, null)).toArray();
        if (!bytes.length)
            return;
        const end = bytes.lastIndexOf(10);
        if (end < 0) {
            rest.push(...bytes);
            continue;
        }
        const whole = new Uint8Array(rest.length + end);
        whole.set(rest);
        whole.set(bytes.subarray(0, end), rest.length);
        rest = [...bytes.subarray(end + 1)];
        onLines(decoder.decode(whole).split('\n'));
    }
}

/**
 * Follows a part of the phone's log, so that the phone can tell when something
 * happens. Calls back once for each kind of event in what arrives together.
 */
export class PhoneLog {
    constructor(serial, filter, parse, onEvent) {
        this._follow(['-s', serial, 'shell', `logcat -v brief -T 1 ${filter}`], parse, onEvent).catch(logError);
    }

    async _follow(command, parse, onEvent) {
        while (!this._stopped) {
            this._process = Gio.Subprocess.new([ADB, ...command],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            await this._read(parse, onEvent).catch(logError);
            await retryLater();
        }
    }

    _read(parse, onEvent) {
        return readLines(this._process.get_stdout_pipe(), lines => {
            for (const event of new Set(lines.map(parse))) {
                if (event && !this._stopped)
                    onEvent(event);
            }
        });
    }

    stop() {
        this._stopped = true;
        this._process.force_exit();
    }
}

/** Calls back when the phone gets a notification or call, or its battery level changes. */
export const followEvents = (serial, onEvent) =>
    new PhoneLog(serial, '-b events -s notification_enqueue battery_level', parseEvent, onEvent);

const CALLS = 'dumpsys telephony.registry | grep -E "mCallState=|mCallIncomingNumber="';

export async function getCall(serial) {
    return parseCall(await shell(serial, CALLS));
}

// The same keys do other things when the phone isn't ringing, so look first.
const whileRinging = (serial, key) =>
    shell(serial, `if ${CALLS} | grep -q "mCallState=1"; then input keyevent ${key}; fi`);

export const silenceCall = serial => whileRinging(serial, 'KEYCODE_VOLUME_DOWN');
export const declineCall = serial => whileRinging(serial, 'KEYCODE_ENDCALL');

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
        ? `am start -a android.intent.action.SET_TIMER --ei ${extra}.LENGTH 1 --ez ${extra}.SKIP_UI true --es ${extra}.MESSAGE PalmDeck`
        : 'am start -a android.intent.action.DISMISS_TIMER');
    if (output.includes('Error'))
        throw new Error('The phone’s clock app did not answer');
}

export async function getRecentApps(serial) {
    return parseRecentApps(await shell(serial, 'dumpsys activity recents'));
}

/** With their buttons, if the phone app is there to press them. */
export async function getNotifications(serial) {
    const output = await shell(serial,
        `dumpsys notification --noredact; echo; echo '${BUTTONS}'; cat ${APP_FILES}/buttons 2>/dev/null; true`);
    const [notifications, buttons] = output.split(`\n${BUTTONS}\n`);
    return addButtons(parseNotifications(notifications), buttons ?? '');
}

/**
 * Shares the clipboard with the phone. `onCopy` gets text copied there; `paste`
 * puts text on the phone's clipboard.
 */
export class PhoneClipboard {
    constructor(serial, onCopy) {
        this._run(serial, onCopy).catch(logError);
    }

    async _run(serial, onCopy) {
        const helper = '/data/local/tmp/palmdeck-clipboard.jar';
        while (!this._stopped) {
            try {
                await adb('-s', serial, 'push', ICON_HELPER, helper);
                if (this._stopped)
                    return;
                this._process = Gio.Subprocess.new([ADB, '-s', serial, 'shell',
                    `CLASSPATH=${helper} exec app_process / Clipboard`],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                await readLines(this._process.get_stdout_pipe(), lines => {
                    for (const line of lines.map(text => text.trim())) {
                        if (line && line !== 'ready' && !this._stopped)
                            onCopy(new TextDecoder().decode(GLib.base64_decode(line)));
                    }
                });
            } catch (error) {
                logError(error);
            }
            this._process?.force_exit();
            this._process = null;
            await retryLater();
        }
    }

    paste(text) {
        try {
            this._process?.get_stdin_pipe().write_all(`${GLib.base64_encode(new TextEncoder().encode(text))}\n`, null);
        } catch {
            // The phone just left.
        }
    }

    stop() {
        this._stopped = true;
        this._process?.force_exit();
    }
}

/** Saves the apps' icons as <package>.png in a folder. */
export async function getIcons(serial, ids, dir) {
    const helper = '/data/local/tmp/palmdeck-icons.jar';
    await adb('-s', serial, 'push', ICON_HELPER, helper);
    GLib.mkdir_with_parents(dir, 0o700);

    // A broken icon can crash the helper: skip that one and ask for the rest.
    let left = ids;
    for (let tries = 0; left.length && tries < 10; tries++) {
        const process = Gio.Subprocess.new([ADB, '-s', serial, 'exec-out',
            `CLASSPATH=${helper} app_process / Icons 96 ${left.map(quote).join(' ')} 2>/dev/null`],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const [output] = await process.communicate_async(null, null);
        const icons = parseIcons(output.toArray());
        for (const {id, png} of icons)
            GLib.file_set_contents(`${dir}/${id}.png`, png);
        const last = left.indexOf(icons.at(-1)?.id);
        left = left.slice(last + 2);
    }
}

/** Quotes a name for the phone's shell. */
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;

export async function listFiles(serial, path) {
    return parseFiles(await shell(serial, `cd ${quote(path)} && { ls -lp 2>/dev/null; true; }`));
}

/** Files and folders with the text in their name, in this folder and all folders inside it. */
export async function findFiles(serial, path, text, limit) {
    return parseFound(await shell(serial, `find ${quote(`${path}/`)} -mindepth 1 -iname ${
        quote(namePattern(text))} -exec ls -ldp {} + 2>/dev/null | head -n ${limit}`));
}

export async function listStorages(serial) {
    return parseStorages(await shell(serial, 'sm list-volumes public; df -k /storage/* 2>/dev/null; true'));
}

export async function makeFolder(serial, path) {
    await shell(serial, `mkdir ${quote(path)}`);
}

/** Fails if the new name is taken. */
export async function renameFile(serial, path, newPath) {
    const [from, to] = [quote(path), quote(newPath)];
    // The phone sees "a" and "A" as the same name, so that needs a step between.
    await shell(serial, path.toLowerCase() === newPath.toLowerCase()
        ? `mv ${from} ${quote(`${newPath}.palmdeck`)} && mv ${quote(`${newPath}.palmdeck`)} ${to}`
        : `[ -e ${to} ] && { echo File exists; exit 1; }; mv ${from} ${to}`);
}

/** Deletes files, and folders with everything in them. */
export async function deleteFiles(serial, paths) {
    await shell(serial, `rm -rf ${paths.map(quote).join(' ')}`);
}

export async function sendFile(serial, path, folder = '/sdcard/Download/') {
    await adb('-s', serial, 'push', path, folder);
}

/** A path for a new file in this folder, never one that exists. */
export function freePath(dir, name) {
    const [, base, extension] = name.match(/^(.+?)(\.[^.]*)?$/);
    let path = `${dir}/${name}`;
    for (let i = 1; GLib.file_test(path, GLib.FileTest.EXISTS); i++)
        path = `${dir}/${base} (${i})${extension ?? ''}`;
    return path;
}

/** Copies a file from the phone into a folder here, without replacing any. */
export async function download(serial, remote, dir) {
    const path = freePath(dir, GLib.path_get_basename(remote));
    await adb('-s', serial, 'pull', remote, path);
    return path;
}

const PHOTOS = 'content://media/external/images/media';

/** All photos, newest first. */
export async function listPhotos(serial) {
    return parsePhotos(await shell(serial,
        `content query --uri ${PHOTOS} --projection _id:_data --sort "date_added DESC"`));
}

/** Small copies of the photos, as a map of photo id to file. */
export async function getPreviews(serial, photos, dir) {
    GLib.mkdir_with_parents(dir, 0o700);
    const file = id => `${dir}/${id}.jpg`;
    const missing = () => photos.filter(({id}) => !GLib.file_test(file(id), GLib.FileTest.EXISTS));

    // The phone keeps previews of most photos: copy those in one go. This
    // fails if any is missing, so the rest are made one by one below.
    if (missing().length) {
        await adb('-s', serial, 'pull',
            ...missing().map(({id}) => `/sdcard/Pictures/.thumbnails/${id}.jpg`), dir).catch(() => {});
    }
    for (const {id} of missing()) {
        await saveOutput(serial, ['content', 'read', '--uri', `${PHOTOS}/${id}/thumbnail`],
            file(id)).catch(logError);
    }
    const lacking = new Set(missing());
    return new Map(photos.filter(photo => !lacking.has(photo)).map(({id}) => [id, file(id)]));
}

/** Deletes the previews of all but these photos. */
export function keepPreviews(photos, dir) {
    const keep = new Set(photos.map(({id}) => `${id}.jpg`));
    for (const info of Gio.File.new_for_path(dir)
        .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)) {
        if (!keep.has(info.get_name()))
            GLib.unlink(`${dir}/${info.get_name()}`);
    }
}

/** The newest text messages. */
export async function getMessages(serial, count) {
    return parseMessages(await shell(serial,
        'content query --uri content://sms --projection thread_id:address:date:type:read:body ' +
        `--sort "date DESC LIMIT ${count}"`));
}

export async function getContacts(serial) {
    return parseContacts(await shell(serial,
        'content query --uri content://com.android.contacts/data/phones --projection data1:display_name'));
}

/** Opens a conversation in the phone's own messages app. */
export async function openChat(serial, address) {
    const output = await shell(serial,
        `am start -a android.intent.action.SENDTO -d ${quote(`smsto:${encodeURIComponent(address)}`)}`);
    if (output.includes('Error'))
        throw new Error('The phone’s messages app did not answer');
}

/** Runs a command on the phone and saves its raw output, unless it is empty. */
async function saveOutput(serial, command, path) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_SILENCE});
    launcher.set_stdout_file_path(path);
    try {
        await launcher.spawnv([ADB, '-s', serial, 'exec-out', ...command]).wait_check_async(null);
        if (Gio.File.new_for_path(path).query_info('standard::size', 0, null).get_size() === 0)
            throw new Error('The phone sent nothing');
    } catch (error) {
        GLib.unlink(path);
        throw error;
    }
}

/** Presses a media key: play-pause, next or previous. */
export async function pressMediaKey(serial, key) {
    await shell(serial, `cmd media_session dispatch ${key}`);
}

export async function openLink(serial, link) {
    const output = await shell(serial, `am start -a android.intent.action.VIEW -d ${quote(link)}`);
    if (output.includes('Error'))
        throw new Error('No app on the phone opens this link');
}

/** Installs an .apk, or updates the app and keeps its data. */
export async function installApp(serial, path) {
    const output = await adb('-s', serial, 'install', '-r', path);
    if (!output.includes('Success'))
        throw new Error(output.trim());
}

// --- PalmDeck's own app on the phone, see phone/ ---

/** Calls back when the phone app has something for this computer. */
export const followPhoneApp = (serial, onCall) =>
    new PhoneLog(serial, '-b main -s PalmDeck:I', line => line.match(/^I\/PalmDeck.*?: (\w+)/)?.[1], onCall);

const REMOTE = `${GLib.get_user_runtime_dir()}/palmdeck-remote`;

/**
 * Opens a connection to the remote on the phone. Its name and secret are in a
 * file that other apps on the phone can't read or write.
 */
export async function openRemote(serial) {
    const [name, secret] = (await shell(serial, `cat ${APP_FILES}/remote`)).trim().split(' ');
    if (!/^palmdeck-[0-9a-f]{32}$/.test(name) || !secret)
        throw new Error('The remote on the phone is closed');
    await adb('-s', serial, 'forward', `localfilesystem:${REMOTE}`, `localabstract:${name}`);
    return {path: REMOTE, secret};
}

export const closeRemote = serial => adb('-s', serial, 'forward', '--remove', `localfilesystem:${REMOTE}`);

/** Its version number, or 0 when it isn't on the phone. */
export async function phoneAppVersion(serial) {
    const output = await shell(serial, `pm list packages --show-versioncode ${PHONE_APP}`);
    return Number(output.match(/palmdeck versionCode:(\d+)/)?.[1] ?? 0);
}

/** Lets the phone app turn wireless debugging on, answer while the phone sleeps and press notification buttons. */
export async function setUpPhoneApp(serial) {
    await shell(serial, `pm grant ${PHONE_APP} android.permission.WRITE_SECURE_SETTINGS`);
    await shell(serial, `dumpsys deviceidle whitelist +${PHONE_APP}`);
    await shell(serial, `cmd notification allow_listener ${PHONE_APP}/${PHONE_APP}.Replies`);
}

export async function openPhoneApp(serial) {
    await shell(serial, `am start -n ${PHONE_APP}/.MainActivity`);
}

/** Tells the phone app who is here. `isHome` is whether to reconnect on its Wi-Fi. */
export async function greetPhoneApp(serial, computer, isHome) {
    await shell(serial, `content call --uri content://${PHONE_APP} --method hello --arg ${
        quote(computer)} --extra home:b:${isHome}`);
}

/** Presses a button of a notification, with an answer if it asks for one. */
export async function pressButton(serial, {key, number}, answer = '') {
    const output = await shell(serial, `content call --uri content://${PHONE_APP} --method press --arg ${quote(key)} ` +
        `--extra number:i:${number} --extra answer:s:${GLib.base64_encode(new TextEncoder().encode(answer))} 2>&1`);
    if (!output.includes('Result:'))
        throw new Error('The phone didn’t press it');
}

/** What the phone app wants to send. */
export async function listOutbox(serial) {
    return parseOutbox(await shell(serial, `cd ${OUTBOX} 2>/dev/null && stat -c '%s %n' */* 2>/dev/null; true`));
}

/** Saves an item of the outbox here. It only leaves the phone once it is complete. */
export async function takeFromOutbox(serial, {id, size, file}, path) {
    await adb('-s', serial, 'pull', `${OUTBOX}/${id}/${file}`, path);
    if (Gio.File.new_for_path(path).query_info('standard::size', 0, null).get_size() !== size) {
        GLib.unlink(path);
        throw new Error('The file arrived incomplete');
    }
    await shell(serial, `rm -rf ${OUTBOX}/${id}`);
}

/** Presses the power button, which locks at once, unless the screen is off already. */
export async function lock(serial) {
    await shell(serial,
        'if dumpsys power | grep mWakefulness=Awake >/dev/null; then input keyevent KEYCODE_POWER; fi');
}

export async function wake(serial) {
    await shell(serial, 'input keyevent KEYCODE_WAKEUP');
}

export async function takeScreenshot(serial) {
    const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
        GLib.get_home_dir();
    const time = GLib.DateTime.new_now_local().format('%Y-%m-%d %H-%M-%S');
    const path = `${dir}/Phone ${time}.png`;
    await saveOutput(serial, ['screencap', '-p'], path);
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
