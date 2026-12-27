// Drives the real window against tests/fake. Run with tests/ui.sh.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Graphene from 'gi://Graphene';
import * as Adb from '../src/adb.js';
import {editCommands} from '../src/commands.js';
import {PhoneLink} from '../src/link.js';
import {showPreview} from '../src/preview.js';
import {settings} from '../src/settings.js';
import {MainWindow} from '../src/window.js';
import {FakePhone} from './phone.js';

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const shots = GLib.getenv('PALMDECK_SHOTS');
let failed = 0;
const check = (name, ok, detail = '') => {
    print(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : detail}`);
    failed += ok ? 0 : 1;
};
async function until(test) {
    for (let i = 0; i < 100 && !test(); i++)
        await wait(100);
    return test();
}
async function shoot(win, name) {
    let w, h, node;
    const drawn = await until(() => {
        [w, h] = [win.get_width(), win.get_height()];
        const snapshot = new Gtk.Snapshot();
        new Gtk.WidgetPaintable({widget: win}).snapshot(snapshot, w, h);
        node = snapshot.to_node();
        return node;
    });
    if (!drawn) {
        print(`skip picture ${name}: nothing drawn`);
        return;
    }
    win.get_renderer().render_texture(node, new Graphene.Rect().init(0, 0, w, h))
        .save_to_png(`${shots}/${name}.png`);
}
const names = win => Array.from({length: win._apps.model.n_items}, (_, i) => win._apps.model.get_item(i).app.name);
const log = () => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(GLib.getenv('PALMDECK_TEST_LOG'))[1]).trim().split('\n');
    } catch {
        return [];
    }
};

const app = new Adw.Application({application_id: 'io.github.kushalshah0.PalmDeckTest'});
app.connect('activate', () => test().catch(error => {
    logError(error);
    failed++;
}).finally(() => app.quit()));

/** Pretends to be GNOME's remote input and a music player. */
function fakeDesktop() {
    const input = [];
    const played = [];
    const song = {status: 'Playing'};
    const own = (name, path, xml, methods) => {
        for (const info of Gio.DBusNodeInfo.new_for_xml(`<node>${xml}</node>`).interfaces) {
            Gio.DBus.session.register_object(path, info, (_c, _s, _p, _i, method, args, invocation) =>
                invocation.return_value(methods(method, args.recursiveUnpack())),
            (_c, _s, _p, _i, property) => property === 'PlaybackStatus' ? GLib.Variant.new_string(song.status)
                : new GLib.Variant('a{sv}', {
                    'xesam:title': GLib.Variant.new_string('Resham'), 'xesam:artist': new GLib.Variant('as', ['Asha']),
                    'mpris:artUrl': GLib.Variant.new_string(Gio.File.new_for_path('data/icons/' + song.icon).get_uri()),
                }), null);
        }
        Gio.DBus.session.own_name(name, 0, null, null);
    };
    song.icon = Gio.File.new_for_path('data/icons').enumerate_children('standard::name', 0, null).next_file(null).get_name();
    const M = 'org.gnome.Mutter.RemoteDesktop';
    const method = (name, types) => `<method name="${name}">${[...types].map(t => `<arg type="${t}" direction="in"/>`).join('')}</method>`;
    own(M, '/org/gnome/Mutter/RemoteDesktop',
        `<interface name="${M}"><method name="CreateSession"><arg type="o" direction="out"/></method></interface>`,
        () => new GLib.Variant('(o)', ['/session']));
    own(M, '/session', `<interface name="${M}.Session">${method('Start', '')}${method('Stop', '')}${
        method('NotifyPointerMotionRelative', 'dd')}${method('NotifyPointerButton', 'ib')}${
        method('NotifyPointerAxis', 'ddu')}${method('NotifyKeyboardKeysym', 'ub')}</interface>`,
    (name, args) => {
        input.push([name.replace('Notify', ''), ...args].join(' '));
        return null;
    });
    own('org.mpris.MediaPlayer2.test', '/org/mpris/MediaPlayer2', `<interface name="org.mpris.MediaPlayer2.Player">${
        ['Play', 'Pause', 'PlayPause', 'Next', 'Previous'].map(name => method(name, '')).join('')
    }<property name="PlaybackStatus" type="s" access="read"/><property name="Metadata" type="a{sv}" access="read"/></interface>`,
    name => {
        played.push(name);
        song.status = {Play: 'Playing', Pause: 'Paused'}[name] ?? song.status;
        return null;
    });
    return {input, played, song};
}

async function test() {
    Gtk.Settings.get_default().gtk_xft_dpi = 96 * 1024; // The off-screen display has none
    const win = new MainWindow(app);
    const toasts = [];
    win._toast = text => toasts.push(text);
    win.present();
    const fromPhone = [];
    const setClipboard = win._clipboardSync._clipboard.set;
    win._clipboardSync._clipboard.set = function (value) {
        fromPhone.push(value);
        return setClipboard.call(this, value);
    };
    check('starts with no phone', win._stack.visible_child_name === 'status');
    win._found('PalmDeck y', '127.0.0.1', 1);
    check('says when a phone only needs its key', win._statusTitle.label === 'Your phone is here');
    win._isNear = false;
    win._showNoPhone([]);
    await wait(200);
    await shoot(win, 'no-phone');
    check('retries a refused connection and loads apps', await until(() => win._apps.model.n_items === 5), names(win));
    check('replaces an old adb server', GLib.file_test(`${GLib.getenv('PALMDECK_TEST_LOG')}.server`, GLib.FileTest.EXISTS));
    check('asks again when the phone does not answer', win._phone.serial === 'FAKE1');
    await wait(3000);
    check('USB and Wi-Fi shown as one phone', win._phones.length === 1 && win._phone.serial === 'FAKE1');
    await wait(300);
    check('battery', win._details.label === 'USB · Battery 81%, charging', win._details.label);

    check('storage', win._storageText.label === '154 GB free of 205 GB', win._storageText.label);
    check('volume shown', win._volume.get_value() === 5 && win._volume.adjustment.upper === 15);
    for (const level of [7, 8, 9])
        win._volume.emit('change-value', Gtk.ScrollType.JUMP, level);
    await wait(1000);
    const sent = new TextDecoder().decode(GLib.file_get_contents(
        `${GLib.getenv('PALMDECK_TEST_LOG')}.volume`)[1]).match(/\d+$/gm).join();
    check('dragging the volume sends the first and last', sent === '7,9', sent);

    win._ring.activate(null);
    await wait(200);
    check('rings', win._ring.state.unpack());
    win._ring.activate(null);
    await wait(200);
    const rings = new TextDecoder().decode(GLib.file_get_contents(
        `${GLib.getenv('PALMDECK_TEST_LOG')}.ring`)[1]).match(/SET_TIMER|DISMISS_TIMER/g).join();
    check('stops ringing', !win._ring.state.unpack() && rings === 'SET_TIMER,DISMISS_TIMER', rings);
    const recordLabel = () => win._recordLabel.label;
    win._record.activate(null);
    check('waits until it records', recordLabel() === 'Starting…' && !win._record.enabled, recordLabel());
    check('then shows the time', await until(() => recordLabel() === 'Stop 0:01') && win._record.enabled, recordLabel());
    const {path: video, done} = win._recording;
    await shoot(win, 'recording');
    win._record.activate(null);
    await done;
    check('stops recording and keeps the video', await until(() => !win._record.state.unpack()) &&
        GLib.file_test(video, GLib.FileTest.EXISTS) && toasts.at(-1).startsWith('Saved Phone '), toasts.at(-1));
    GLib.unlink(video);
    const never = `${GLib.getenv('PALMDECK_TEST_LOG')}.neverstarts`;
    GLib.file_set_contents(never, '');
    win._record.activate(null);
    await until(() => win._recording && GLib.file_test(win._recording.path, GLib.FileTest.EXISTS));
    const {path: empty} = win._recording;
    win._recording.stop();
    check('keeps no empty video', await until(() => !win._record.state.unpack()) &&
        !GLib.file_test(empty, GLib.FileTest.EXISTS) && toasts.at(-1).startsWith('Nothing was recorded'), toasts.at(-1));
    GLib.unlink(never);
    GLib.file_set_contents(`${GLib.getenv('PALMDECK_TEST_LOG')}.norecord`, '');
    win._record.activate(null);
    check('says why it can’t record', await until(() => toasts.at(-1) === 'Couldn’t record: Could not record') &&
        !win._record.state.unpack(), toasts.at(-1));
    const text = name => {
        try {
            return new TextDecoder().decode(GLib.file_get_contents(`${GLib.getenv('PALMDECK_TEST_LOG')}.${name}`)[1]);
        } catch {
            return '';
        }
    };
    win._webcamAction.activate(null);
    check('webcam', await until(() => text('webcam').includes('--camera-facing=front')) &&
        text('webcam').includes('--v4l2-sink=/dev/fake') && text('webcam').trim().endsWith('palmdeck_mic_in') && win._webcamAction.state.unpack(), text('webcam'));
    await wait(200);
    win._webcamAction.activate(null);
    check('webcam off', await until(() => !win._webcamAction.state.unpack()) && toasts.at(-1) === 'Webcam off', toasts.at(-1));
    check('microphone off', await until(() => !GLib.file_test(`/proc/${text('microphone').trim()}`, GLib.FileTest.EXISTS)));
    win._mediaRow.get_last_child().emit('clicked');
    check('next song', await until(() => text('sent').includes('media_session dispatch next')), text('sent'));
    win.lookup_action('lock').activate(null);
    check('locks', await until(() => toasts.at(-1) === 'Phone locked') &&
        GLib.file_test(`${GLib.getenv('PALMDECK_TEST_LOG')}.locked`, GLib.FileTest.EXISTS), toasts.at(-1));
    const link = win._linkDialog();
    check('needs a link', !link.dialog.get_response_enabled('open'));
    link.entry.text = "example.com/it's";
    await wait(500);
    await shoot(win, 'link');
    link.dialog.emit('response', 'open');
    link.dialog.force_close();
    check('sends a link, quoted', await until(() => text('sent').includes("-d 'https://example.com/it'\\''s'")), text('sent'));
    const install = win._installDialog(['/tmp/my app.apk']);
    await wait(500);
    await shoot(win, 'install');
    install.force_close();
    check('asks before installing', !text('sent').includes('install'));
    win._dropped(['/tmp/notes.txt']);
    check('sends other dropped files', await until(() => text('push').includes('/tmp/notes.txt /sdcard/Download/')), text('push'));
    GLib.unlink(`${GLib.getenv('PALMDECK_TEST_LOG')}.push`);
    await win._install(['/tmp/my app.apk', '/tmp/bad.apk']);
    check('installs, and says why not', toasts.includes('Installed my app.apk') &&
        toasts.at(-1) === 'Couldn’t install bad.apk: INSTALL_FAILED_INVALID_APK', toasts.at(-1));

    win._silent.activate(null);
    await wait(300);
    check('undoes a refused switch', !win._silent.state.unpack() &&
        toasts.at(-1) === 'The phone didn’t accept that', toasts.at(-1));

    check('notifications, without ongoing ones', win._notifications.length === 1 &&
        win._notificationRow.visible && win._notifications[0].title === 'Asha (2)', JSON.stringify(win._notifications));
    const appName = () => win._notificationList.get_first_child()?.child.get_first_child().label;
    check('notifications use the app name', await until(() => appName() === 'WhatsApp'), appName());
    const icons = await until(() => GLib.file_test(win._apps._iconPath('org.notes'), GLib.FileTest.EXISTS));
    check('app icons', icons);
    check('recent apps', await until(() => win._apps.recent.get_first_child()?.child.get_last_child().label === 'Maps'));

    const app_ = name => win._apps.apps.find(({name: n}) => n === name);
    win._apps.toggleFavourite(app_('WhatsApp'));
    check('favourite moves to top', names(win)[0] === 'WhatsApp');
    await wait(300);
    await shoot(win, 'phone');
    const side = win._panes.get_first_child();
    check('two panes when wide', side.get_width() < 320 && win._frame.visible, side.get_width());
    const small = new MainWindow(app);
    small.set_default_size(400, 640);
    small.present();
    check('one column when narrow', await until(() => small._phone && small._narrow) &&
        small._panes.orientation === Gtk.Orientation.VERTICAL && !small._volumeRow.visible &&
        !small._frame.visible);
    await until(() => small._apps.model.n_items);
    await wait(1000); // The page fades in
    await shoot(small, 'narrow');
    small.lookup_action('quit').activate(null); // Closing alone would keep it for alerts
    win._apps.search.text = 'map';
    check('search filters', await until(() => names(win).join() === 'Maps'));
    win._apps.search.text = '';

    const all = win._apps.apps;
    win._apps.apps = Array.from({length: 60}, (_, i) => ({name: `App ${i}`, id: `test.app${i}`}));
    win._apps._show();
    check('first apps only', names(win).length === 24 && win._apps._more.label === 'Show more (36)', win._apps._more.label);
    await wait(300);
    await shoot(win, 'more-apps');
    win._apps._more.emit('clicked');
    win._apps._more.emit('clicked');
    check('more apps', names(win).length === 60 && !win._apps._more.visible, names(win).length);
    win._apps.apps = all;
    win._apps._limit = 24;
    win._apps._show();

    const one = win._notifications;
    win._notifications = Array.from({length: 5}, (_, i) => ({...one[0], key: `${i}`, title: `Note ${i}`}));
    win._showNotifications();
    const notes = () => win._notificationList.observe_children().get_n_items();
    check('first notifications only', notes() === 3 && win._moreNotifications.label === 'Show more (2)', notes());
    win._moreNotifications.emit('clicked');
    check('more notifications', notes() === 5 && win._moreNotifications.label === 'Show less', notes());
    win._allNotifications = false;
    win._notifications = one;
    win._showNotifications();

    const {_photos: photos, _files: files} = win;
    check('photos wait for their tab', photos._model.n_items === 0);
    const {_messages: messages} = win;
    win._tabs.visible_child_name = 'messages';
    check('conversations with contact names', await until(() => messages._chats.length === 2) &&
        messages._chats[0].name === 'Asha, Home', JSON.stringify(messages._chats));
    await wait(300);
    await shoot(win, 'messages');
    messages.open('4');
    check('opens a conversation', messages.widget.visible_child_name === 'chat' && messages._reply.visible);
    await wait(300);
    await shoot(win, 'chat');
    messages._reply.emit('clicked');
    const reply = `${GLib.getenv('PALMDECK_TEST_LOG')}.reply`;
    check('replies in the phone’s app', await until(() => GLib.file_test(reply, GLib.FileTest.EXISTS)) &&
        new TextDecoder().decode(GLib.file_get_contents(reply)[1]).includes("'smsto:%2B9779800000001'"));
    check('and opens the phone screen', await until(() => log().filter(Boolean).length === 1), log());
    messages.open('7');
    const copy = messages._bubbles.get_last_child().get_last_child();
    check('finds a login code', copy.label === 'Copy 482913', copy.label);
    await wait(500);
    await shoot(win, 'code');
    copy.emit('clicked');
    const copied = await new Promise(resolve => win.get_clipboard().read_text_async(null, (board, result) =>
        resolve(board.read_text_finish(result))));
    check('copies it', copied === '482913' && toasts.at(-1) === 'Copied 482913', copied);
    check('no reply to a company name', !messages._reply.visible);
    win._windows._open.clear();
    GLib.unlink(GLib.getenv('PALMDECK_TEST_LOG'));
    win._tabs.visible_child_name = 'photos';
    check('photos, with one preview made separately', await until(() => photos._model.n_items === 3));
    await wait(300);
    await shoot(win, 'photos');
    photos._select.active = true;
    photos._choose(photos._model.get_item(0));
    photos._choose(photos._model.get_item(1));
    photos._choose(photos._model.get_item(2));
    photos._choose(photos._model.get_item(2));
    check('selects photos', photos._saveChosen.label === 'Save 2', photos._saveChosen.label);
    await wait(500);
    await shoot(win, 'select');
    await photos._saveAll();
    check('saves them together', toasts.at(-1) === 'Saved 2 photos in Pictures' && !photos._select.active, toasts.at(-1));
    const many = `${GLib.getenv('PALMDECK_TEST_LOG')}.many`;
    GLib.file_set_contents(many, '');
    await photos.load(win._phone);
    check('first photos only', photos._model.n_items === 24 && photos._more.label === 'Show more (36)', photos._more.label);
    const kept = photos._model.get_item(0);
    photos._more.emit('clicked');
    check('more photos, without redrawing the first', await until(() => photos._model.n_items === 48) &&
        photos._model.get_item(0) === kept, photos._model.n_items);
    await wait(300);
    await shoot(win, 'more-photos');
    const again = new photos.constructor(() => {});
    again._phone = win._phone;
    again._showLast();
    check('photos from last time right away', again._model.n_items === 24, again._model.n_items);

    win._tabs.visible_child_name = 'messages';
    await messages.load(win._phone);
    messages.open(null);
    const rows = () => messages._list.observe_children().get_n_items();
    check('first conversations only', rows() === 20 && messages._chats.length === 22 && messages._more.visible, rows());
    messages._more.emit('clicked');
    check('more conversations', await until(() => rows() === 22) && messages._more.visible, rows());
    messages._more.emit('clicked');
    check('reads older ones from the phone', await until(() => rows() === 30 && messages._read === 1000), `${rows()} ${messages._read}`);
    messages.open('1');
    const bubbles = () => (messages._bubbles.observe_children().get_n_items() - 1) / 2;
    check('newest messages only', bubbles() === 30 && messages._earlier.visible, bubbles());
    await wait(500);
    await shoot(win, 'more-chat');
    const drawnBottom = () => {
        const view = messages._bubbles.get_ancestor(Gtk.ScrolledWindow);
        const [, box] = messages._bubbles.get_last_child().compute_bounds(view);
        return Math.round(view.get_height() - box.origin.y - box.size.height);
    };
    if (messages._settling) // Without a viewer, broadway draws no frames
        print('skip opens at the newest message: nothing drawn');
    else
        check('opens at the newest message', Math.abs(drawnBottom()) < 30, drawnBottom());
    messages._earlier.emit('clicked');
    check('earlier messages', await until(() => bubbles() === messages._chat.messages.length || bubbles() === 60), bubbles());
    messages._earlier.emit('clicked');
    check('no button at the first message', await until(() => !messages._hasOlder && !messages._earlier.visible),
        `${messages._hasOlder} ${bubbles()} ${messages._chat.messages.length}`);
    GLib.unlink(many);

    win._tabs.visible_child_name = 'files';
    const fileNames = () => Array.from({length: files._model.n_items}, (_, i) => files._model.get_item(i).file.name).join();
    check('files, folders first', await until(() => fileNames() === 'My Music,notes.txt'), fileNames());
    const {_search: search} = files;
    const crumbs = () => {
        const labels = [];
        for (let child = files._crumbs.get_first_child(); child; child = child.get_next_sibling()) {
            if (child instanceof Gtk.Button)
                labels.push(child.child.label);
        }
        return labels.join();
    };
    check('nothing to go back to', !files._back.sensitive);
    search.text = 'NOTE';
    check('filters the open folder at once', await until(() => fileNames() === 'notes.txt'), fileNames());
    check('says when nothing is found', await until(() => files._message.label === 'Nothing found'), files._message.label);
    search.text = 'song';
    check('searches the folders inside', await until(() => fileNames() === "Songs,song's.mp3"), fileNames());
    await wait(300);
    await shoot(win, 'files-search');
    await files.load(win._phone);
    check('keeps the results when read again', fileNames() === "Songs,song's.mp3", fileNames());
    await files._go('/sdcard/My Music');
    files._back.emit('clicked');
    check('goes back to the search', fileNames() === "Songs,song's.mp3" && search.text === 'song' && !files._back.sensitive,
        `${fileNames()} ${search.text}`);
    await wait(600);
    check('without searching again', text('find').trim().split('\n').length === 1, text('find'));
    files._go('/sdcard/My Music/A long folder name for this/Another folder inside it/The last one');
    await wait(400);
    await shoot(win, 'files-deep');
    files._goUp();
    check('goes up one folder', crumbs().endsWith('Another folder inside it') && search.text === '', crumbs());
    files._crumbs.get_first_child().emit('clicked');
    check('the path leads to the top', crumbs() === 'Internal storage', crumbs());
    check('shows the folder again', await until(() => fileNames() === 'My Music,notes.txt'), fileNames());

    const inside = (widget, type) => {
        if (widget instanceof type)
            return widget;
        for (let child = widget?.get_first_child(); child; child = child.get_next_sibling()) {
            const found = inside(child, type);
            if (found)
                return found;
        }
        return null;
    };
    const copies = () => GLib.file_test(`${GLib.getenv('XDG_CACHE_HOME')}/palmdeck/files/notes.txt`, GLib.FileTest.EXISTS);
    const preview = (path, size = 900) => showPreview(files.widget, 'FAKE1',
        {name: GLib.path_get_basename(path), path, size}, () => files._save(path));
    let dialog = preview('/sdcard/notes.txt');
    const shown = await until(() => inside(dialog.child, Gtk.TextView));
    check('previews a text', shown?.buffer.text.trim() === '/sdcard/notes.txt' && copies(), shown?.buffer.text);
    await wait(500);
    await shoot(win, 'preview-text');
    let closed = false;
    dialog.connect('closed', () => (closed = true));
    dialog.force_close();
    if (await until(() => closed)) // It fades out first, which takes a viewer
        check('removes the copy after a preview', await until(() => !copies()));
    else
        print('skip removes the copy after a preview: nothing drawn');
    dialog = preview('/sdcard/card.png');
    check('previews a picture', await until(() => inside(dialog.child, Gtk.Picture)?.paintable));
    await wait(500);
    await shoot(win, 'preview-picture');
    dialog.force_close();
    dialog = preview('/sdcard/backup.xyz');
    await wait(60);
    dialog.close();
    dialog = preview('/sdcard/film.mp4', 9e8);
    await wait(500);
    check('asks before copying a big file', inside(dialog.child, Adw.StatusPage)?.child.get_first_child().label.startsWith('This is a big file'));
    await shoot(win, 'preview-big');
    dialog.force_close();

    check('lists the storages', await until(() => files._storages.length === 2), files._storages.length);
    files._storageMenu.popup();
    await wait(500);
    await shoot(win, 'storages');
    await shoot(files._storageMenu.popover, 'storage-menu');
    files._storageList.emit('row-activated', files._storageList.get_row_at_index(1));
    check('opens the SD card', await until(() => fileNames() === 'card.png') && files._path.startsWith('/storage/') &&
        crumbs() === 'SD card', fileNames());
    files._storageList.emit('row-activated', files._storageList.get_row_at_index(0));
    await until(() => fileNames() === 'My Music,notes.txt');

    files._select.active = true;
    const pick = position => files._view.emit('activate', position);
    pick(0);
    pick(1);
    check('selects files and folders', files._path === '/sdcard' && files._count.label === '2 selected' &&
        !files._rename.sensitive, files._count.label);
    await wait(300);
    await shoot(win, 'files-select');
    let ask = files._deleteDialog([...files._chosen.values()]);
    await wait(400);
    await shoot(win, 'files-delete');
    ask.emit('response', 'cancel');
    ask.force_close();
    check('deletes nothing without a yes', text('changes') === '');
    pick(0);
    check('one can be renamed', files._rename.sensitive);
    const rename = files._renameDialog([...files._chosen.values()][0]);
    check('needs a new name', !rename.dialog.get_response_enabled('ok'));
    rename.entry.text = "it's.txt";
    await wait(400);
    await shoot(win, 'files-rename');
    rename.dialog.emit('response', 'ok');
    rename.dialog.force_close();
    check('renames', await until(() => toasts.at(-1) === "Renamed to it's.txt") &&
        text('changes').includes("[ -e '/sdcard/it'\\''s.txt' ]") && !files._select.active, text('changes'));
    ask = files._deleteDialog(files._files);
    await wait(400);
    ask.emit('response', 'delete');
    ask.force_close();
    check('deletes', await until(() => text('changes').includes("rm -rf '/sdcard/My Music' '/sdcard/notes.txt'")), text('changes'));
    const folder = files._newFolder();
    folder.entry.text = 'Taken';
    await wait(400);
    folder.dialog.emit('response', 'ok');
    folder.dialog.force_close();
    check('says when a name is taken', await until(() => toasts.at(-1) === 'That name is already used here'), toasts.at(-1));
    files._select.active = true;
    pick(1);
    await files._saveAll([...files._chosen.values()]);
    check('saves the selected', toasts.at(-1) === 'Saved 1 item in Downloads' && !files._select.active, toasts.at(-1));
    await files._go('/sdcard/My Music');
    check('opens a folder', fileNames() === "song's.mp3" && crumbs() === 'Internal storage,My Music', `${fileNames()} ${crumbs()}`);
    await wait(300);
    await shoot(win, 'files');
    const saveDir = GLib.dir_make_tmp('palmdeck-XXXXXX');
    const saved = [];
    for (let i = 0; i < 2; i++)
        saved.push(GLib.path_get_basename(await Adb.download('FAKE1', '/sdcard/a.b.txt', saveDir)));
    check('never replaces a file here', saved.join() === 'a.b.txt,a.b (1).txt', saved.join());
    for (const name of saved)
        GLib.unlink(`${saveDir}/${name}`);
    GLib.rmdir(saveDir);
    await files.send(['/tmp/x y.txt']);
    const pushed = new TextDecoder().decode(GLib.file_get_contents(
        `${GLib.getenv('PALMDECK_TEST_LOG')}.push`)[1]).trim();
    check('sends into the open folder', pushed === '/tmp/x y.txt /sdcard/My Music/', pushed);
    win._tabs.visible_child_name = 'apps';

    Gtk.Widget.prototype.activate_action.call(win, 'win.open-phone', null);
    win._open(app_('Camera'));
    win._open(app_('Chrome'));
    check('opens three windows', await until(() => log().length === 3), log());
    check('only one window has sound', log().filter(line => !line.includes('--no-audio')).length === 1);
    await win._open(app_('Maps'));
    check('limits app windows', toasts.at(-1).startsWith('Close an app first'), toasts.at(-1));
    await win._open();
    check('no duplicate window', toasts.at(-1) === 'Galaxy A17 5G is already open', toasts.at(-1));
    win._windows._open.clear();
    await win._open(app_('Notes'));
    check('shows scrcpy errors', toasts.at(-1) === 'Could not create display', toasts.at(-1));

    const alerts = [];
    const withdrawn = [];
    let offered = [];
    win._alerts._notify = (id, title, body, {buttons = []} = {}) => {
        alerts.push(`${title}|${body}`);
        offered = buttons;
    };
    app.withdraw_notification = id => withdrawn.push(id);
    win._alerts._page.isWatched = () => false;
    const put = (name, value) => GLib.file_set_contents(`${GLib.getenv('PALMDECK_TEST_LOG')}.${name}`, value);
    const happens = line => {
        const stream = Gio.File.new_for_path(`${GLib.getenv('PALMDECK_TEST_LOG')}.events`).append_to(0, null);
        stream.write_all(`${line}\n`, null);
        stream.close(null);
    };
    const arrives = rest => happens(`I/notification_enqueue( 1): [1,2,a.chat,1,NULL,0,Notification(${rest}),0]`);
    const record = (key, title, importance = 4) => `    NotificationRecord(0x9: pkg=org.notes user=UserHandle{0} importance=${importance} key=${key}: Notification(channel=x))
      flags=AUTO_CANCEL
            when=${key.length}000/1
            extras={
                android.title=String (${title})
                android.text=String (Hello)
            }
`;
    await win._updateNotifications();
    check('no alerts for what was there before', alerts.length === 0, alerts);
    put('new', record('0|n', 'Bina') + record('0|quiet', 'Weather', 2));
    arrives('flags=AUTO_CANCEL category=msg');
    check('alerts for a new notification', await until(() => alerts.length) && alerts.join() === 'Bina|Hello\nNotes', alerts);
    await win._updateNotifications();
    check('alerts once', alerts.length === 1, alerts);
    const logcat = text('logcat').trim();
    const board = win.get_clipboard();
    check('clipboard from the phone', fromPhone[0] === 'from phone', fromPhone);
    const toPhone = () => text('clipboard').trim().split('\n');
    const sentCount = toPhone().length;
    check('text from the phone is not sent back', !toPhone().includes(GLib.base64_encode(new TextEncoder().encode('from phone'))), toPhone());
    board.set('from here');
    check('clipboard to the phone', await until(() => toPhone().at(-1) === GLib.base64_encode(new TextEncoder().encode('from here'))), toPhone());
    board.set_content(Gdk.ContentProvider.new_union([Gdk.ContentProvider.new_for_value('secret'),
        Gdk.ContentProvider.new_for_bytes('x-kde-passwordManagerHint', new GLib.Bytes(new TextEncoder().encode('secret')))]));
    await wait(700);
    check('keeps passwords here', toPhone().length === sentCount + 1, toPhone());
    put('new', '');
    await win._updateNotifications();
    check('goes away with the one on the phone', withdrawn.toSorted().join() === '0|n,0|quiet', withdrawn);

    put('ringing', '');
    arrives('flags=ONGOING_EVENT category=call');
    check('shows who is calling', await until(() => alerts.length === 2) &&
        alerts[1] === 'Asha, Home is calling|9800000001 · Galaxy A17 5G', alerts[1]);
    win._alerts._answer('decline'); // The small window took over the buttons
    check('declines a call', await until(() => withdrawn.at(-1) === 'call') && text('answer').includes('KEYCODE_ENDCALL'), text('answer'));

    const battery = async (level, charging) => {
        put('battery', `  AC powered: ${charging}\n  level: ${level}\n`);
        await win._updateStatus();
        return alerts.at(-1);
    };
    put('battery', '  AC powered: false\n  level: 20\n');
    happens('I/battery_level( 1): [20,1,1]');
    check('low battery', await until(() => alerts.length === 3) && alerts[2].startsWith('Galaxy A17 5G: battery low|20%'), alerts[2]);
    await battery(19, false);
    check('only once', alerts.length === 3, alerts);
    await battery(99, true);
    check('fully charged', (await battery(100, true)).includes('fully charged') && alerts.length === 4, alerts);
    await battery(99, true);
    await battery(100, true);
    check('also once', alerts.length === 4, alerts);

    // The phone app and its encrypted link
    const certificate = Gio.TlsCertificate.new_from_files(`${GLib.getenv('PALMDECK_TEST_KEYS')}/cert.pem`, `${GLib.getenv('PALMDECK_TEST_KEYS')}/key.pem`);
    const pem = file => new TextDecoder().decode(GLib.file_get_contents(`${GLib.getenv('PALMDECK_TEST_KEYS')}/${file}`)[1])
        .split('-----')[2].replaceAll('\n', '');
    const phone = new FakePhone(certificate);
    const keys = {secret: 'secret1', port: phone.port, address: '127.0.0.1', service: 'PalmDeck x', cert: pem('cert.pem')};
    put('link', JSON.stringify(keys));
    const links = [];
    const told = [];
    const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
    const shared = name => GLib.file_test(`${downloads}/${name}`, GLib.FileTest.EXISTS);
    const asked = what => phone.asked.filter(([name]) => name === what).map(([, details]) => details);
    win._openHere = link => links.push(link);
    win._tell = text => told.push(text);
    phone.shared = {1001: 'photo', 1002: 'half', 1003: 'https://example.com/a?b=1', 1004: 'two\nlines', 1005: 'https://copied.example'};
    const items = [[1001, 5, 'f', 'from/phone.jpg'], [1003, 25, 't', ''], [1004, 9, 't', ''], [1005, 22, 'c', '']];
    phone.answers.outbox = () => items.filter(([id]) => id in phone.shared).map(([id, size, kind, name]) => ({id, size, kind, name}));
    const add = win._phoneAppDialog();
    await wait(400);
    await shoot(win, 'phone-app');
    add.emit('response', 'add');
    add.force_close();
    check('adds the phone app', await until(() => toasts.at(-1) === 'The phone app is ready') &&
        text('setup').includes('pm grant') && text('pair').includes(`--arg '${settings.computer}'`), toasts.at(-1));
    check('links with it', await until(() => win._phone.link && win._name.label === 'Asha’s phone' &&
        win._details.label === 'Wi-Fi · Battery 64%'), `${win._name.label} ${win._details.label}`);
    check('gets what the phone shares', await until(() => told.length === 3) && shared('from_phone.jpg') &&
        links.join() === 'https://example.com/a?b=1' && told.includes('Text from your phone is copied') &&
        told.includes('Copied from your phone') && !GLib.file_test(`/proc/${logcat}`, GLib.FileTest.EXISTS) && fromPhone.at(-1) === 'https://copied.example' &&
        phone.taken.includes('1001 done'), `${told} ${links}`);
    items.push([1002, 100, 'f', 'broken.bin']);
    // The fake phone sends less than it said, and hangs up.
    const broken = win._phone.link.take({id: 1002, size: 100}, `${downloads}/broken.bin`).then(() => 'took it', () => 'failed');
    await wait(500);
    phone.hangUp();
    check('keeps no incomplete file', await broken === 'failed' && !shared('broken.bin') && !phone.taken.includes('1002 done'));
    items.pop();

    phone.answers.notifications = () => [{key: '0|n', app: 'org.new', name: 'New app', title: 'Bina', text: 'Hi', time: 5, quiet: false,
        once: false, buttons: [{key: '0|n', number: 1, isReply: true, label: 'Reply'}, {key: '0|n', number: 2, isReply: false, label: 'Mark as read'}]}];
    alerts.length = 0;
    phone.event('notification');
    check('alerts over the link, with buttons', await until(() => alerts.length) && alerts.join() === 'Bina|Hi\nNew app' &&
        offered.map(([label]) => label).join() === 'Reply,Mark as read', `${alerts} ${offered}`);
    await shoot(win, 'reply-button');
    phone.answers.press = () => {
        throw new Error('The notification is gone');
    };
    const form_ = await win._alerts.press(JSON.parse(offered[0][2]));
    await wait(400);
    await shoot(form_.window, 'reply');
    check('a reply needs some text', !form_.button.sensitive);
    form_.entry.text = 'See you: at 5 \u{1F44D}';
    form_.button.emit('clicked');
    check('says when a reply fails', await until(() => form_.problem.visible) && form_.entry.sensitive);
    phone.answers.press = () => null;
    let sent_ = false;
    form_.window.connect('close-request', () => {
        sent_ = true;
        return false;
    });
    form_.button.emit('clicked');
    check('sends the reply', await until(() => sent_) && JSON.stringify(asked('press').at(-1)) ===
        '{"key":"0|n","number":1,"answer":"See you: at 5 \u{1F44D}"}', JSON.stringify(asked('press')));
    await win._alerts.press(JSON.parse(offered[1][2]));
    check('presses other buttons', asked('press').at(-1).number === 2 && asked('press').at(-1).answer === '');
    board.set('over the link');
    check('clipboard over the link', await until(() => asked('clipboard').at(-1)?.text === 'over the link'), JSON.stringify(asked('clipboard')));
    win._volume.emit('change-value', Gtk.ScrollType.JUMP, 9);
    check('volume over the link', await until(() => asked('volume').at(-1)?.level === 9));
    const toSend = `${downloads}/to send.txt`;
    GLib.file_set_contents(toSend, 'from here\n');
    await win._sendPaths([toSend]);
    check('sends files over the link', phone.files['to send.txt'] === 'from here\n', JSON.stringify(phone.files));

    Adb.useDebugging(win._debugging); // The small window took over
    const seen = win._adbPhones;
    win._adbPhones = [];
    win._photos._phone = null;
    phone.asked = [];
    await wait(400);
    check('needs no debugging until then', !asked('debug').length);
    win._tabs.visible_child_name = 'photos';
    win._tabWaits && win._photos.load(win._phone); // This test's window may not be in front
    check('turns debugging on for photos', await until(() => asked('debug').length) && asked('debug')[0].on === true);
    win._adbPhones = seen;
    check('then reads them', await until(() => win._photos._all.length));
    await wait(1500);
    win._debugging._check();
    check('keeps it on for a while', asked('debug').length === 1, JSON.stringify(asked('debug')));
    win._debugging._of('FAKE1').last = -1e12;
    win._debugging._check();
    check('and turns it off when idle', await until(() => asked('debug').length === 2) && asked('debug')[1].on === false);
    win._tabs.visible_child_name = 'apps';

    const states = [];
    const other = (id, change) => {
        settings.phones[id] = {...keys, ...change};
        const link = new PhoneLink(id, {onState: () => states.push(`${id} ${link.state}`), onEvent() {}, onLine() {}, forward: () => null});
        return link;
    };
    const wrong = [other('BADKEY', {secret: 'x'}), other('BADCERT', {cert: pem('other.pem')})];
    const before = phone.asked.length;
    check('refuses a wrong secret and a wrong certificate', await until(() => states.length === 2) &&
        states.toSorted().join() === 'BADCERT down,BADKEY down' && phone.refused >= 1 && phone.asked.length === before, states);
    wrong.forEach(link => {
        link.stop();
        delete settings.phones[link.id];
    });
    const same = win._phone;
    phone.leave();
    await wait(300);
    check('a short break changes nothing', win._phone === same);
    check('links again by itself', await until(() => phone.isLinked) && win._phone === same);

    // The phone's remote
    const {input, played, song} = fakeDesktop();
    const say = line => line.split('\n').forEach(one => phone.say(one));
    const last = key => phone.said.findLast(message => key in message)?.[key];
    say('key Return');
    await wait(300);
    check('no input before the remote is open', !input.length, input);
    say('remote open');
    check('remote shows the song and volume', await until(() => last('media')) && last('media').title === 'Resham' &&
        last('media').artist === 'Asha' && last('media').playing && last('media').volume === 40, JSON.stringify(phone.said));
    check('remote gets the cover', await until(() => last('cover')) && last('cover').startsWith('/9j/'));
    check('remote gets only names of commands', last('commands').length === 2 && !JSON.stringify(last('commands')).includes('xdg'));
    check('no input session before the first touch', !input.length);
    say('move 3.50 -2\nmove x 1\nbutton 3 1\nbutton 3 0\nbutton 9 1\nscroll 0 4\nkey Next\nkey Nonsense');
    say(`type ${GLib.base64_encode(new TextEncoder().encode('Aé\u0915😀'))}`);
    const wanted = ['Start', 'PointerMotionRelative 3.5 -2', 'PointerButton 273 true', 'PointerButton 273 false', 'PointerAxis 0 4 0',
        ...[Gdk.KEY_Next, 65, 233, Gdk.unicode_to_keyval(0x915), Gdk.unicode_to_keyval(0x1f600)]
            .flatMap(key => [`KeyboardKeysym ${key} true`, `KeyboardKeysym ${key} false`])];
    await until(() => input.length >= wanted.length);
    await wait(200);
    check('remote moves, clicks and types in order', input.join() === wanted.join(), input.join('\n'));
    say('media Next\nmedia Quit');
    check('remote presses media keys', await until(() => played.length) && played.join() === 'Next', played);
    for (let level = 41; level <= 60; level++)
        say(`volume ${level}`);
    say('volume 900');
    check('volume ends at the newest', await until(() => text('speaker').trim() === '60') &&
        text('speakers').trim().split('\n').length < 20, text('speakers'));
    const editor = editCommands(win, () => win._remote.sendCommands());
    await wait(300);
    editor.name.text = 'Mark';
    check('a command needs both parts', !editor.add.sensitive);
    editor.command.text = 'echo "$HOME" > "$PALMDECK_TEST_LOG.ran"';
    editor.add.emit('clicked');
    check('the phone gets the new command', await until(() => last('commands').length === 3) && editor.rows().length === 3);
    say('run nothing; touch /tmp/no');
    say(`run ${last('commands')[2].id}`);
    check('runs only what is in the list', await until(() => GLib.file_test(`${GLib.getenv('PALMDECK_TEST_LOG')}.ran`, GLib.FileTest.EXISTS)));
    await shoot(win, 'commands');
    editor.dialog.force_close();
    say('ring');
    check('rings loudly', await until(() => last('ringing')) && await until(() => text('sound').trim().split('\n').length > 1) &&
        text('speaker').trim() === '90', text('speaker'));
    await shoot(win._remote._bell._window, 'ringing');
    say('ring');
    check('stops and puts the volume back', await until(() => last('ringing') === false && text('speaker').trim() === '60'), text('speaker'));
    say('remote close');
    check('ends the input session with the remote', await until(() => input.at(-1) === 'Stop'), input.at(-1));

    played.length = 0;
    alerts.length = 0;
    phone.answers.call = () => ({state: 'ringing', number: 'Bina'});
    phone.event('call');
    check('shows who calls over the link', await until(() => alerts.length) && alerts[0].startsWith('Bina is calling|'), alerts);
    check('pauses music for a call', await until(() => played.length) && played.join() === 'Pause', played);
    await wait(1000);
    check('and waits for its end', played.length === 1, played);
    phone.answers.call = () => ({state: 'idle', number: ''});
    check('then plays on', await until(() => played.length === 2) && played[1] === 'Play', played);

    for (let i = 0; i < 3 && win.visible; i++) { // The first ones can go to dialogs that still fade out
        win.emit('close-request');
        await wait(300);
    }
    if (win.visible && !closed) {
        print('skip closing keeps it running: dialogs are still open');
        win._stayInBackground();
    } else {
        check('closing keeps it running for alerts', !win.visible && !win._closed);
    }
    phone.answers.notifications = () => [{key: '0|later', app: 'a.b', name: 'B', title: 'Chandra', text: 'x', time: 9, buttons: []}];
    phone.event('notification');
    check('alerts while closed', await until(() => alerts.at(-1).startsWith('Chandra')), alerts.at(-1));
    win.present();
    win.lookup_action('alerts').activate(null);
    check('stops listening when turned off', !win._phone.link._followers.size);
    win.lookup_action('alerts').activate(null);

    win.lookup_action('login').activate(null);
    const autostart = `${GLib.get_user_config_dir()}/autostart/io.github.kushalshah0.PalmDeck.desktop`;
    check('opens at login', new TextDecoder().decode(GLib.file_get_contents(autostart)[1]).includes('palmdeck" --hidden'));
    win.lookup_action('login').activate(null);
    check('or not', !GLib.file_test(autostart, GLib.FileTest.EXISTS));

    await Adb.pair('1.2.3.4:5', '123456');
    check('pairs with the right code', true);
    check('rejects a wrong code', await Adb.pair('1.2.3.4:5', '000000').then(() => false, () => true));
    const about = win._about();
    await wait(600);
    await shoot(win, 'about');
    about.force_close();
    const form = win._pairDialog();
    check('knows the network part', /^(\d+\.){3}$/.test(form.prefix));
    let paired;
    win._pair = (...args) => (paired = args);
    form.host.text = `${form.prefix}42:41001`;
    check('splits a pasted address', form.host.text === '42' && form.port.text === '41001',
        `${form.host.text} / ${form.port.text}`);
    check('needs the code', !form.dialog.get_response_enabled('pair'));
    form.code.text = '123456';
    check('ready to pair', form.dialog.get_response_enabled('pair'));
    form.dialog.emit('response', 'pair');
    check('builds the full address', paired?.join() === `${form.prefix}42:41001,123456`);
    await wait(400);
    await shoot(win, 'pair');
    win._links.get('FAKE1').stop();
    win._links.get('FAKE1').state = 'down';
    await win._onDevices([{serial: 'X', state: 'unauthorized'}]);
    check('asks to allow debugging', win._statusTitle.label === 'Check your phone' && !win.lookup_action('send').enabled);
    win.close();
    await wait(200);
}
await app.runAsync([]);
print(failed ? `${failed} failed` : 'All window tests passed');
imports.system.exit(failed ? 1 : 0);
