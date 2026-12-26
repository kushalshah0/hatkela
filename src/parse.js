// Pure functions that read adb and scrcpy output, and build scrcpy options.

/** Lines of `adb devices` output: "<serial>\t<state>". */
export function parseDevices(text) {
    return text.split('\n')
        .map(line => line.match(/^(.+?)\t(device|unauthorized|offline|authorizing|connecting|no permissions)/))
        .filter(Boolean)
        .map(([, serial, state]) => ({serial, state}));
}

/**
 * `adb track-devices` sends messages as a 4-digit hex length and that many
 * characters. Returns the complete messages and the unread remainder.
 */
export function takeMessages(buffer) {
    const messages = [];
    while (buffer.length >= 4) {
        const length = parseInt(buffer.slice(0, 4), 16);
        if (Number.isNaN(length))
            throw new Error('Unexpected reply from adb');
        if (buffer.length < 4 + length)
            break;
        messages.push(buffer.slice(4, 4 + length));
        buffer = buffer.slice(4 + length);
    }
    return {messages, rest: buffer};
}

/** `scrcpy --list-apps`: " * Name   package" (system) or " - Name   package". */
export function parseApps(text) {
    return text.split('\n')
        .map(line => line.match(/^\s*[*-] (.*\S)\s+([A-Za-z]\w*(?:\.\w+)+)\s*$/))
        .filter(Boolean)
        .map(([, name, id]) => ({name, id}))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** `adb mdns services`: "<name>\t<type>\t<ip:port>". */
export function parseServices(text) {
    return text.split('\n')
        .map(line => line.match(/^(\S.*?)\s+(_adb-tls-\w+)\._tcp\.?\s+(\S+:\d+)\s*$/))
        .filter(Boolean)
        .map(([, name, type, address]) => ({name, type, address}));
}

/** "192.168.1.23" -> "192.168.1." */
export const networkPrefix = ip => ip.slice(0, ip.lastIndexOf('.') + 1);

/**
 * Address from the pairing boxes, or null if incomplete. `host` is the last
 * number of the IP, or a full IP for phones on another network range.
 */
export function pairingAddress(prefix, host, port) {
    const ip = host.includes('.') ? host : prefix + host;
    const parts = ip.split('.');
    const valid = parts.length === 4 &&
        parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255) &&
        /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;
    return valid ? `${ip}:${port}` : null;
}

export function parseBattery(text) {
    const level = text.match(/^\s*level: (\d+)/m);
    if (!level)
        return null;
    return {
        level: Number(level[1]),
        charging: /^\s*(AC|USB|Wireless|Dock) powered: true/m.test(text),
    };
}

/** `df -k /sdcard`, in bytes. */
export function parseStorage(text) {
    const line = text.match(/^\S+\s+(\d+)\s+\d+\s+(\d+)\s+\d+%\s+\/storage/m);
    return line && {total: Number(line[1]) * 1024, free: Number(line[2]) * 1024};
}

/** `content query` on the phone's images, projecting _id:_data. */
export function parsePhotos(text) {
    return [...text.matchAll(/^Row: \d+ _id=(\d+), _data=(.+?)\r?$/gm)]
        .map(([, id, path]) => ({id, path}));
}

/** `content query` on content://sms, as projected by getMessages, newest first. */
export function parseMessages(text) {
    return text.split(/^Row: \d+ (?=thread_id=\d+, address=)/m)
        .map(row => row.match(/^thread_id=(\d+), address=(.*?), date=(\d+), type=(\d+), read=(\d), body=([\s\S]*)$/))
        .filter(Boolean)
        .map(([, chat, address, time, type, read, body]) => ({
            chat, address, time: Number(time), sent: type !== '1', read: read === '1', text: body.trim(),
        }));
}

/** The end of a number, as the start can be written with or without the country code. */
export const numberKey = number => number.replace(/\D/g, '').slice(-9);

/** `content query` on the phone's contacts: a map of number to name. */
export function parseContacts(text) {
    return new Map([...text.matchAll(/^Row: \d+ data1=(.*?), display_name=(.+?)\r?$/gm)]
        .map(([, number, name]) => [numberKey(number), name]));
}

/** Groups messages by conversation, newest first. */
export function conversations(messages, contacts) {
    const chats = new Map();
    for (const {chat: id, address, ...message} of messages) {
        if (!chats.has(id)) {
            // Companies can send from a name, which can't be answered.
            const canReply = /^[+\d][\d\s()-]*$/.test(address);
            const name = canReply && contacts.get(numberKey(address)) || address;
            chats.set(id, {id, address, name, canReply, unread: false, messages: []});
        }
        const chat = chats.get(id);
        chat.messages.push(message);
        chat.unread ||= !message.read;
    }
    return [...chats.values()];
}

/** `ls -lp`, folders first. */
export function parseFiles(text) {
    return [...text.matchAll(/^[-dl]\S+\s+\d+\s+\S+\s+\S+\s+(\d+) \d{4}-\d\d-\d\d \d\d:\d\d (.+?)(\/?)\r?$/gm)]
        .map(([, size, name, slash]) => ({name, folder: slash === '/', size: Number(size)}))
        .sort((a, b) => b.folder - a.folder ||
            a.name.localeCompare(b.name, undefined, {numeric: true}));
}

/** `ls -ldp` on full paths, as sent by findFiles. */
export function parseFound(text) {
    return parseFiles(text).map(({name: path, ...file}) =>
        ({...file, path, name: path.slice(path.lastIndexOf('/') + 1)}))
        .sort((a, b) => b.folder - a.folder ||
            a.name.localeCompare(b.name, undefined, {numeric: true}));
}

/** The text as a `find -iname` pattern that matches any name containing it. */
export function namePattern(text) {
    return `*${text.replace(/[\\*?[\]]/g, '\\$&')}*`;
}

/** `sm list-volumes public` and `df -k`: SD cards and USB drives, after the phone's own storage. */
export function parseStorages(text) {
    const space = mount => {
        const line = text.split(/\r?\n/).map(row => row.split(/\s+/)).find(row => row[5] === mount);
        return line ? {total: Number(line[1]) * 1024, free: Number(line[3]) * 1024} : null;
    };
    return [
        {name: 'Internal storage', path: '/sdcard', space: space('/storage/emulated')},
        // Android gives memory cards the device number 179.
        ...[...text.matchAll(/^public:(\d+)\S* mounted (\S+)/gm)].map(([, major, id]) => ({
            name: major === '179' ? 'SD card' : 'USB drive',
            path: `/storage/${id}`, space: space(`/storage/${id}`),
        })),
    ];
}

/** What helper/icons.jar prints: package name and PNG, each after its length. */
export function parseIcons(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const icons = [];
    let at = 0;
    const next = () => {
        const length = view.getUint32(at);
        const part = bytes.subarray(at + 4, at + 4 + length);
        at += 4 + length;
        return part;
    };
    while (at < bytes.length)
        icons.push({id: new TextDecoder().decode(next()), png: next()});
    return icons;
}

/** `dumpsys activity recents`: packages of recent apps, newest first. */
export function parseRecentApps(text) {
    const ids = text.split('\n')
        .filter(line => line.includes('* Recent #') && !/type=(home|recents)/.test(line))
        .map(line => line.match(/ A=\d+:([\w.]+)/)?.[1])
        .filter(Boolean);
    return [...new Set(ids)];
}

/**
 * `dumpsys notification --noredact`, newest first. Leaves out group headers
 * and ongoing ones such as music players.
 */
export function parseNotifications(text) {
    const list = text.split(/^\s*Notification List:\s*$/m)[1] ?? '';
    const notifications = new Map();
    for (const record of list.split(/^\s+NotificationRecord\(/m).slice(1)) {
        const app = record.match(/pkg=([\w.]+)/)?.[1];
        const key = record.match(/ key=(.+?): Notification\(/)?.[1];
        const flags = record.match(/^\s+flags=(\S*)/m)?.[1] ?? '';
        const extra = name => record.match(new RegExp(
            `^\\s+android\\.${name}=\\w+ \\(([\\s\\S]*?)\\)\\n\\s+(?:[\\w.]+=|\\})`, 'm'))?.[1] ?? '';
        const title = extra('title');
        const body = extra('text');
        if (!app || !key || !(title || body) || /GROUP_SUMMARY|ONGOING_EVENT/.test(flags))
            continue;
        const time = Number(record.match(/^\s+when=(\d+)/m)?.[1] ?? 0);
        notifications.set(key, {
            key, app, title, text: body, time,
            // The phone makes no sound for these, or only for the first of them.
            quiet: Number(record.match(/ importance=(-?\d+)/)?.[1] ?? 3) < 3,
            once: flags.includes('ONLY_ALERT_ONCE'),
        });
    }
    return [...notifications.values()].sort((a, b) => b.time - a.time);
}

/** A line of the phone's event log: 'battery', 'call', 'notification' or null. */
export function parseEvent(line) {
    if (line.includes('battery_level'))
        return 'battery';
    if (!line.includes('notification_enqueue'))
        return null;
    if (/category=call\b|incallui|\.dialer\b/.test(line))
        return 'call';
    // An update (1 after the notification) that makes no sound on the phone either.
    if (line.includes('ONLY_ALERT_ONCE') && /\),1,\d+,\w+\]\s*$/.test(line))
        return null;
    return /ONGOING_EVENT|GROUP_SUMMARY/.test(line) ? null : 'notification';
}

/** Adds the buttons that the phone app can press: "<number>\t<reply or press>\t<key>\t<label>" for each. */
export function addButtons(notifications, text) {
    const buttons = new Map();
    for (const [, number, kind, key, label] of text.matchAll(/^(\d+)\t(reply|press)\t([^\t\n]+)\t(.*?)\r?$/gm)) {
        if (!buttons.has(key))
            buttons.set(key, []);
        buttons.get(key).push({key, number: Number(number), isReply: kind === 'reply', label});
    }
    return notifications.map(notification => ({...notification, buttons: buttons.get(notification.key) ?? []}));
}

/** The phone app's outbox: "<size> <number>/<f or t><name>" for each file or text. */
export function parseOutbox(text) {
    return [...text.matchAll(/^(\d+) (\d+)\/([ft])(.*?)\r?$/gm)].map(([, size, id, kind, name]) => ({
        id, size: Number(size), isText: kind === 't', file: kind + name,
        name: name.replaceAll('/', '_').replace(/^\.+/, '') || 'file',
    }));
}

/** `dumpsys telephony.registry`, which has one state for each SIM. */
export function parseCall(text) {
    const sims = [...text.matchAll(/mCallState=(\d)[\s\S]*?mCallIncomingNumber=(.*)$/gm)];
    const ringing = sims.find(([, state]) => state === '1');
    if (ringing)
        return {state: 'ringing', number: ringing[2].trim()};
    return {state: sims.some(([, state]) => state === '2') ? 'active' : 'idle', number: ''};
}

/** A name a file can have, or null. */
export function fileName(text) {
    const name = text.trim();
    return name && !name.includes('/') && name !== '.' && name !== '..' ? name : null;
}

/** Do Not Disturb, from "zen=<mode>": 0 is off, anything else is a kind of on. */
export function parseSilent(text) {
    const mode = text.match(/^zen=(\d)/m);
    return mode && mode[1] !== '0';
}

/** `cmd media_session volume --get` */
export function parseVolume(text) {
    const volume = text.match(/volume is (\d+) in range \[\d+\.\.(\d+)\]/);
    return volume && {level: Number(volume[1]), max: Number(volume[2])};
}

/** Apps to show: those matching the search, with favourites first. */
export function visibleApps(apps, search, favourites) {
    const query = search.trim().toLowerCase();
    const matches = apps.filter(app =>
        app.name.toLowerCase().includes(query) || app.id.toLowerCase().includes(query));
    return [
        ...matches.filter(app => favourites.includes(app.id)),
        ...matches.filter(app => !favourites.includes(app.id)),
    ];
}

export const QUALITY = {
    smooth: {size: 800, fps: 30, bitRate: '2M'},
    balanced: {size: 1024, fps: 30, bitRate: '4M'},
    sharp: {size: 1600, fps: 60, bitRate: '8M'},
};

export function scrcpyArgs({serial, title, quality, screenOff, app, audio}) {
    const {size, fps, bitRate} = QUALITY[quality] ?? QUALITY.balanced;
    const args = [
        `--serial=${serial}`,
        `--window-title=${title}`,
        '--video-codec=h264',
        `--video-bit-rate=${bitRate}`,
        `--max-fps=${fps}`,
    ];
    if (app) {
        // A phone-shaped display that follows the window when it is resized.
        args.push('--new-display=420x760/160', '--flex-display', '--keep-active',
            '--display-ime-policy=local', `--start-app=${app}`);
    } else {
        args.push(`--max-size=${size}`);
        if (screenOff)
            args.push('--turn-screen-off');
    }
    if (!audio)
        args.push('--no-audio');
    return args;
}

export function recordArgs({serial, sdk, quality, path}) {
    const {size, fps, bitRate} = QUALITY[quality] ?? QUALITY.balanced;
    const args = [
        `--serial=${serial}`,
        '--no-window',
        '--no-playback',
        '--video-codec=h264',
        '--audio-codec=aac',
        `--video-bit-rate=${bitRate}`,
        `--max-fps=${fps}`,
        `--max-size=${size}`,
        `--record=${path}`,
    ];
    // Before Android 13, recording the sound mutes it on the phone.
    if (sdk >= 33)
        args.push('--audio-dup');
    return args;
}

/** The phone's camera, sent to a virtual camera on this computer, with or without its microphone. */
export function webcamArgs({serial, device, camera, microphone}) {
    return [
        `--serial=${serial}`,
        '--no-window',
        ...microphone ? ['--no-video-playback', '--audio-source=mic'] : ['--no-playback', '--no-audio'],
        '--video-source=camera',
        `--camera-facing=${camera}`,
        '--camera-ar=16:9',
        '--max-size=1280',
        '--video-codec=h264',
        `--v4l2-sink=${device}`,
    ];
}

/** A web address from what was typed, or null. */
export function webLink(text) {
    const link = text.trim();
    if (/^https?:\/\/[^\s/]+\S*$/i.test(link))
        return link;
    return /^[\w-]+(\.[\w-]+)+([:/?#]\S*)?$/.test(link) ? `https://${link}` : null;
}

/** The login code in a message, or null: the number closest to a word like "code". */
export function codeIn(text) {
    const words = [...text.matchAll(/\b(otp|code|passcode|pin|password|verification|verify)\b|कोड|ओटीपी/gi)]
        .map(match => match.index);
    if (!words.length)
        return null;
    // Not part of a longer number, a date, an amount or a phone number.
    const numbers = [...text.matchAll(/(?<![\d+*#/.,:])(?<!\d-)(?<!(?:rs|npr|inr|usd|\$|₹|रु)\.?\s*)(\d{3}[ -]\d{3}|\d{4,8})(?![\d*#]|[/.,:-]\d)/gi)];
    const distance = ({index}) => Math.min(...words.map(word => Math.abs(word - index)));
    const best = numbers.sort((a, b) => distance(a) - distance(b))[0];
    return best ? best[1].replace(/\D/g, '') : null;
}
