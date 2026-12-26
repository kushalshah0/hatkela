import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {run} from './adb.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');

const call = async (name, path, iface, method, args = null) => {
    const reply = await Gio.DBus.session.call(name, path, iface, method, args, null,
        Gio.DBusCallFlags.NONE, -1, null);
    return reply.recursiveUnpack();
};

// --- Mouse and keyboard ---

const MUTTER = 'org.gnome.Mutter.RemoteDesktop';
const MOUSE = {1: 0x110, 2: 0x112, 3: 0x111}; // Left, middle, right in the kernel's numbers

/** Moves the mouse and types on this computer, through GNOME. */
export class Input {
    async start() {
        [this._path] = await call(MUTTER, '/org/gnome/Mutter/RemoteDesktop', MUTTER, 'CreateSession');
        await call(MUTTER, this._path, `${MUTTER}.Session`, 'Start');
    }

    /** Nobody waits for the answer: the next move is already there. */
    _notify(method, signature, ...args) {
        Gio.DBus.session.call(MUTTER, this._path, `${MUTTER}.Session`, method, new GLib.Variant(signature, args),
            null, Gio.DBusCallFlags.NONE, -1, null).catch(() => {});
    }

    move(x, y) {
        this._notify('NotifyPointerMotionRelative', '(dd)', x, y);
    }

    scroll(x, y) {
        this._notify('NotifyPointerAxis', '(ddu)', x, y, 0);
    }

    button(number, down) {
        if (MOUSE[number])
            this._notify('NotifyPointerButton', '(ib)', MOUSE[number], down);
    }

    _press(key) {
        this._notify('NotifyKeyboardKeysym', '(ub)', key, true);
        this._notify('NotifyKeyboardKeysym', '(ub)', key, false);
    }

    key(name) {
        const key = Gdk.keyval_from_name(name);
        if (key !== Gdk.KEY_VoidSymbol)
            this._press(key);
    }

    type(text) {
        for (const character of text)
            this._press(character === '\n' ? Gdk.KEY_Return : Gdk.unicode_to_keyval(character.codePointAt(0)));
    }

    stop() {
        this._notify('Stop', '()');
    }
}

// --- Music ---

const MPRIS = 'org.mpris.MediaPlayer2';
const PLAYER = `${MPRIS}.Player`;
const COVER_SIZE = 480;

const control = (name, method) => call(name, '/org/mpris/MediaPlayer2', PLAYER, method);

async function listPlayers() {
    const [names] = await call('org.freedesktop.DBus', '/', 'org.freedesktop.DBus', 'ListNames');
    const players = await Promise.all(names.filter(name => name.startsWith(`${MPRIS}.`)).map(async name => {
        try {
            const [{PlaybackStatus, Metadata = {}}] = await call(name, '/org/mpris/MediaPlayer2',
                'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', [PLAYER]));
            return {
                name, playing: PlaybackStatus === 'Playing',
                title: Metadata['xesam:title'] ?? '', artist: [Metadata['xesam:artist'] ?? []].flat().join(', '),
                cover: Metadata['mpris:artUrl'] ?? '',
            };
        } catch {
            return null; // It just closed
        }
    }));
    return players.filter(Boolean);
}

/** The player that plays, or the one that did before. */
export class Music {
    async read() {
        const players = await listPlayers();
        const player = players.find(({playing}) => playing) ??
            players.find(({name}) => name === this._name) ?? players[0];
        this._name = player?.name;
        return player ?? {playing: false, title: '', artist: '', cover: ''};
    }

    async press(button) {
        if (this._name && ['Previous', 'PlayPause', 'Next'].includes(button))
            await control(this._name, button);
    }
}

/** Pauses all that plays and returns it, for resumePlayers(). */
export async function pausePlayers() {
    const playing = (await listPlayers()).filter(player => player.playing);
    await Promise.all(playing.map(({name}) => control(name, 'Pause').catch(logError)));
    return playing.map(({name}) => name);
}

export const resumePlayers = names => Promise.all(names.map(name => control(name, 'Play').catch(() => {})));

/** The picture in the size the phone shows, as base64. Only pictures that are on this computer. */
export function readCover(url) {
    if (!url.startsWith('file://'))
        return '';
    try {
        const picture = GdkPixbuf.Pixbuf.new_from_file_at_scale(
            Gio.File.new_for_uri(url).get_path(), COVER_SIZE, COVER_SIZE, true);
        return GLib.base64_encode(picture.save_to_bufferv('jpeg', ['quality'], ['85'])[1]);
    } catch {
        return '';
    }
}

const SPEAKER = '@DEFAULT_SINK@';

export async function getVolume() {
    return Number((await run(['pactl', 'get-sink-volume', SPEAKER])).match(/(\d+)%/)?.[1] ?? 0);
}

export async function setVolume(level) {
    await run(['pactl', 'set-sink-volume', SPEAKER, `${level}%`]);
    await run(['pactl', 'set-sink-mute', SPEAKER, level ? '0' : '1']);
}

// --- Find this computer ---

const SOUND = '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga';
const RING_SECONDS = 60;
const RING_VOLUME = 90;

/** Rings this computer until someone finds it. */
export class Bell {
    constructor(application, onChange) {
        this._application = application;
        this._onChange = onChange;
    }

    get ringing() {
        return Boolean(this._window);
    }

    toggle() {
        if (this.ringing)
            this._window.close();
        else
            this._ring().catch(logError);
    }

    async _ring() {
        const button = new Gtk.Button({
            label: 'Stop ringing', halign: Gtk.Align.CENTER, css_classes: ['pill', 'suggested-action'],
        });
        const page = new Adw.ToolbarView({content: new Adw.StatusPage({
            icon_name: 'audio-volume-high-symbolic', title: 'Here I am', description: 'Your phone is looking for this computer.',
            child: button, css_classes: ['compact'],
        })});
        page.add_top_bar(new Adw.HeaderBar({show_title: false}));
        const window = this._window = new Adw.Window({
            application: this._application, title: 'Ringing', content: page, default_width: 380, default_height: 360,
        });
        button.connect('clicked', () => window.close());
        window.connect('close-request', () => {
            this._window = null;
            this._sound?.force_exit();
            this._onChange();
            return false;
        });
        window.present();
        this._onChange();

        const before = await getVolume();
        const wasMuted = (await run(['pactl', 'get-sink-mute', SPEAKER])).includes('yes');
        const end = GLib.get_monotonic_time() + RING_SECONDS * 1e6;
        try {
            await setVolume(Math.max(before, RING_VOLUME));
            while (window === this._window && GLib.get_monotonic_time() < end) {
                this._sound = Gio.Subprocess.new(['paplay', SOUND], Gio.SubprocessFlags.STDERR_SILENCE);
                await this._sound.wait_check_async(null).catch(error => {
                    if (window === this._window)
                        throw error; // Not stopped by us
                });
            }
        } finally {
            await run(['pactl', 'set-sink-volume', SPEAKER, `${before}%`]);
            if (wasMuted)
                await run(['pactl', 'set-sink-mute', SPEAKER, '1']);
            if (window === this._window)
                window.close();
        }
    }
}
