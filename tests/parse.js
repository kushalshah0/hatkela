// Run with: gjs -m tests/parse.js
import * as P from '../src/parse.js';

let failed = 0;
function check(name, actual, expected) {
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== e) {
        failed++;
        printerr(`FAIL ${name}\n  got      ${a}\n  expected ${e}`);
    }
}

check('devices', P.parseDevices('List of devices attached\nABC\tdevice\n1.2.3.4:5\tunauthorized\n\n'),
    [{serial: 'ABC', state: 'device'}, {serial: '1.2.3.4:5', state: 'unauthorized'}]);
check('Wi-Fi name with a space', P.parseDevices('adb-R5-x (2)._adb-tls-connect._tcp\tdevice\n'),
    [{serial: 'adb-R5-x (2)._adb-tls-connect._tcp', state: 'device'}]);
check('messages split across reads', P.takeMessages('0000000bABC\tdevice\n000bAB'),
    {messages: ['', 'ABC\tdevice\n'], rest: '000bAB'});
check('apps', P.parseApps('[server] INFO: List of apps:\n * Settings                       com.android.settings\n - A long name (beta) 2 org.x.app_2\n'),
    [{name: 'A long name (beta) 2', id: 'org.x.app_2'}, {name: 'Settings', id: 'com.android.settings'}]);
check('services', P.parseServices('List of discovered mdns services\nadb-R5-x (2)\t_adb-tls-connect._tcp\t192.168.1.5:4000\nstudio-1\t_adb-tls-pairing._tcp.\t192.168.1.5:4001\n'),
    [{name: 'adb-R5-x (2)', type: '_adb-tls-connect', address: '192.168.1.5:4000'},
        {name: 'studio-1', type: '_adb-tls-pairing', address: '192.168.1.5:4001'}]);
check('battery', P.parseBattery('  AC powered: false\n  USB powered: true\n  level: 81\n'),
    {level: 81, charging: true});
check('no battery', P.parseBattery('error'), null);
check('storage', P.parseStorage('Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/fuse      1000 400 600  40% /storage/emulated\n'),
    {total: 1024000, free: 614400});
check('photos', P.parsePhotos('Row: 0 _id=12, _data=/storage/emulated/0/DCIM/a, b.jpg\r\nRow: 1 _id=9, _data=/storage/emulated/0/x.png\n'),
    [{id: '12', path: '/storage/emulated/0/DCIM/a, b.jpg'}, {id: '9', path: '/storage/emulated/0/x.png'}]);
const sms = P.parseMessages('Row: 0 thread_id=4, address=+9779800000001, date=9, type=1, read=0, body=a\r\nRow: 1 b, date=1\nRow: 1 thread_id=7, address=NTC, date=8, type=1, read=1, body=\nRow: 2 thread_id=4, address=9800000001, date=7, type=2, read=1, body=c\n');
check('messages', sms.map(({chat, time, sent, read, text}) => [chat, time, sent, read, text]),
    [['4', 9, false, false, 'a\r\nRow: 1 b, date=1'], ['7', 8, false, true, ''], ['4', 7, true, true, 'c']]);
check('conversations', P.conversations(sms, P.parseContacts('Row: 0 data1=980-000 0001, display_name=Asha, Home\n'))
    .map(({name, canReply, unread, messages}) => [name, canReply, unread, messages.length]),
[['Asha, Home', true, true, 2], ['NTC', false, false, 1]]);
check('files', P.parseFiles("total 8\n-rw-rw---- 1 u0_a1 media_rw 12 2026-01-02 10:00 it's 10.txt\n-rw-rw---- 1 u0_a1 media_rw 5 2026-01-02 10:00 it's 9.txt\ndrwxrws--- 2 u0_a1 media_rw 3452 2026-01-02 10:00 My Music/\n"),
    [{name: 'My Music', folder: true, size: 3452}, {name: "it's 9.txt", folder: false, size: 5},
        {name: "it's 10.txt", folder: false, size: 12}]);
check('found files', P.parseFound("-rw-rw---- 1 u0_a1 media_rw 12 2026-01-02 10:00 /sdcard/z/a b.txt\ndrwxrws--- 2 u0_a1 media_rw 3452 2026-01-02 10:00 /sdcard/z/B/\n"),
    [{folder: true, size: 3452, path: '/sdcard/z/B', name: 'B'}, {folder: false, size: 12, path: '/sdcard/z/a b.txt', name: 'a b.txt'}]);
check('search pattern', P.namePattern('a*[1]?\\'), '*a\\*\\[1\\]\\?\\\\*');
check('storages', P.parseStorages('public:179,1 mounted 12AB-34CD\npublic:8,1 mounted EF01\npublic:8,2 unmounted null\nFilesystem 1K-blocks Used Available Use% Mounted on\n/dev/fuse 100 40 60 40% /storage/emulated\n/dev/fuse 10 4 6 40% /storage/12AB-34CD\n'),
    [{name: 'Internal storage', path: '/sdcard', space: {total: 102400, free: 61440}},
        {name: 'SD card', path: '/storage/12AB-34CD', space: {total: 10240, free: 6144}},
        {name: 'USB drive', path: '/storage/EF01', space: null}]);
const icon = (id, png) => [0, 0, 0, id.length, ...new TextEncoder().encode(id), 0, 0, 0, png.length, ...png];
check('icons', P.parseIcons(new Uint8Array([...icon('a.b', [1, 2]), ...icon('c.d', [])]))
    .map(({id, png}) => [id, [...png]]), [['a.b', [1, 2]], ['c.d', []]]);
check('recent apps', P.parseRecentApps(`  * Recent #0: Task{1 #5 type=home A=1:com.launcher}
  * Recent #1: Task{2 #6 type=standard A=10:a.maps U=0}
  * Recent #2: Task{3 #7 type=standard I=com.x/.Main}
  * Recent #3: Task{4 #8 type=standard A=10:a.maps U=0}`), ['a.maps']);
const note = (key, flags, when, title, text) => `    NotificationRecord(0x1: pkg=a.chat user=UserHandle{0} id=1 tag=null importance=4 key=${key}: Notification(channel=x))
      flags=${flags}
            when=${when}/9
            extras={
                android.title=String (${title})
                android.reduced.images=Boolean (true)
                android.text=SpannableString (${text})
            }
`;
check('notifications', P.parseNotifications(`Current state\n  Notification List:\n${
    note('0|a', 'AUTO_CANCEL', 5, 'Old', 'x')}${note('0|b', '0', 9, 'Asha (2)', 'line 1\nline (2)')}${
    note('0|c', 'GROUP_SUMMARY', 7, 'Group', 'x')}${note('0|d', 'ONGOING_EVENT|NO_CLEAR', 8, 'Music', 'x')}`)
    .map(({title, text}) => [title, text]), [['Asha (2)', 'line 1\nline (2)'], ['Old', 'x']]);
check('quiet notifications', P.parseNotifications(`Notification List:\n${note('0|a', 'ONLY_ALERT_ONCE', 5, 'Old', 'x')}${
    note('0|b', '0', 4, 'Low', 'x').replace('importance=4', 'importance=2')}`).map(({quiet, once}) => [quiet, once]),
[[false, true], [true, false]]);
const event = (app, rest) => P.parseEvent(`I/notification_enqueue( 1233): [1,2,${app},1,NULL,0,Notification(channel=x flags=${rest}),0]`);
check('events', [event('a.chat', 'AUTO_CANCEL category=msg'), event('a.music', 'ONGOING_EVENT|NO_CLEAR'),
    event('a.phone', 'ONGOING_EVENT category=call'), event('com.samsung.android.incallui', 'ONGOING_EVENT'),
    P.parseEvent('I/battery_level( 1233): [81,4392,329]'), P.parseEvent('--------- beginning of events')],
['notification', null, 'call', 'call', 'battery', null]);
const sim = (state, number) => `    mCallState=${state}\n    mCallIncomingNumber=${number}\n    mCallStateLists={}\n`;
check('quiet updates', ['0,1,NULL]', '1,1,NULL]'].map(end =>
    P.parseEvent(`I/notification_enqueue( 1): [1,Notification(channel=x flags=ONLY_ALERT_ONCE),${end}`)), ['notification', null]);
check('calls', [sim(0, '1') + sim(1, '+977 98'), sim(0, '1') + sim(2, ''), sim(0, '55') + sim(0, ''), ''].map(P.parseCall),
    [{state: 'ringing', number: '+977 98'}, {state: 'active', number: ''}, {state: 'idle', number: ''}, {state: 'idle', number: ''}]);
check('file names', [' a b.txt ', 'a/b', '..', ' ', '.hidden'].map(P.fileName), ['a b.txt', null, null, null, '.hidden']);
check('notification buttons', P.addButtons([{key: '0|a|1|null|5'}, {key: '0|b'}], '1\treply\t0|a|1|null|5\tReply to Asha\n2\tpress\t0|a|1|null|5\tMark as read\n0\topen\t0|b\tx\n')
    .map(({buttons}) => buttons.map(({number, isReply, label}) => [number, isReply, label])),
[[[1, true, 'Reply to Asha'], [2, false, 'Mark as read']], []]);
check('phone app outbox', P.parseOutbox("5 12/fit's b.txt\n9 13/t\n1 14/f../x\n").map(({id, size, isText, file, name}) => [id, size, isText, file, name]),
    [['12', 5, false, "fit's b.txt", "it's b.txt"], ['13', 9, true, 't', 'file'], ['14', 1, false, 'f../x', '_x']]);
check('silent', ['zen=0', 'zen=2', 'zen=null'].map(P.parseSilent), [false, true, null]);
check('volume', P.parseVolume('[V] Connecting to AudioService\n[V] volume is 5 in range [0..15]\n'), {level: 5, max: 15});
check('no volume', P.parseVolume('cmd: not found'), null);
check('network prefix', P.networkPrefix('192.168.1.23'), '192.168.1.');
check('pairing address', [
    P.pairingAddress('192.168.1.', '5', '41001'), P.pairingAddress('192.168.1.', '10.0.0.7', '41001'),
    P.pairingAddress('192.168.1.', '', '41001'), P.pairingAddress('192.168.1.', '256', '41001'),
    P.pairingAddress('192.168.1.', '5', ''), P.pairingAddress('192.168.1.', '5', '70000'),
    P.pairingAddress('', '5', '41001'),
], ['192.168.1.5:41001', '10.0.0.7:41001', null, null, null, null, null]);
const apps = [{name: 'Camera', id: 'a.cam'}, {name: 'Maps', id: 'a.maps'}, {name: 'Notes', id: 'a.notes'}];
check('favourites first', P.visibleApps(apps, '', ['a.notes']).map(app => app.name), ['Notes', 'Camera', 'Maps']);
check('search', P.visibleApps(apps, ' MAP', ['a.notes']).map(app => app.name), ['Maps']);
const phone = P.scrcpyArgs({serial: 'S', title: 'P', quality: 'smooth', screenOff: true, audio: true});
check('phone window', [phone.includes('--max-size=800'), phone.includes('--turn-screen-off'), phone.includes('--no-audio')], [true, true, false]);
const app = P.scrcpyArgs({serial: 'S', title: 'P', quality: 'x', screenOff: true, app: 'a.b', audio: false});
check('app window', [app.includes('--start-app=a.b'), app.includes('--turn-screen-off'), app.includes('--no-audio')], [true, false, true]);
const record = sdk => P.recordArgs({serial: 'S', sdk, quality: 'sharp', path: '/v/a b.mp4'});
check('recording', [record(33).includes('--record=/v/a b.mp4'), record(33).includes('--max-size=1600'), record(33).includes('--audio-dup'), record(32).includes('--audio-dup')], [true, true, true, false]);
check('webcam with microphone', P.webcamArgs({serial: 'S', device: '/dev/video9', camera: 'back', microphone: true}).slice(2, 4),
    ['--no-video-playback', '--audio-source=mic']);
check('webcam', P.webcamArgs({serial: 'S', device: '/dev/video9', camera: 'back'})
    .filter(arg => /facing|sink|audio/.test(arg)), ['--no-audio', '--camera-facing=back', '--v4l2-sink=/dev/video9']);
check('links', ['https://a.np/x?y=1', ' example.com/a ', 'hello', 'two words.com', 'file:///etc/x', 'javascript:x', ''].map(P.webLink),
    ['https://a.np/x?y=1', 'https://example.com/a', null, null, null, null, null]);
check('login codes', ['Your OTP is 482913.', '1234 is your verification code', 'G-551204 is your Google code',
    'Use code 123 456 to log in', 'Your code: 5512. Paid Rs. 45000 on 2026/12/26', 'OTP for Rs 2500 is 908172, valid till 2026-12-26',
    'Call 9800000001 for the code', 'Balance is 4500', 'Dial *1234# for the code', 'तपाईंको कोड 7788 हो'].map(P.codeIn),
['482913', '1234', '551204', '123456', '5512', '908172', null, null, null, '7788']);

print(failed ? `${failed} failed` : 'All parse tests passed');
imports.system.exit(failed ? 1 : 0);
