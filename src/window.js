import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {Alerts} from './alerts.js';
import {AppsTab} from './apps.js';
import {ClipboardSync} from './clipboard.js';
import {editCommands} from './commands.js';
import {APP_ID, APP_NAME, VERSION} from './config.js';
import {Debugging, serialOf} from './debugging.js';
import {FilesTab} from './files.js';
import {findPhones, PhoneLink} from './link.js';
import {MessagesTab} from './messages.js';
import {moreButton} from './more.js';
import {pairingAddress, webLink} from './parse.js';
import {PhoneApp} from './phoneapp.js';
import {Remote} from './remote.js';
import {PhotosTab} from './photos.js';
import {Recording, Webcam, Windows} from './scrcpy.js';
import {save, settings} from './settings.js';
import {openAgain, openAtLogin, opensAtLogin, wasUpdated} from './startup.js';
import {Microphone, webcamDevice} from './webcam.js';

Gio._promisify(Gtk.FileDialog.prototype, 'open', 'open_finish');
Gio._promisify(Gtk.FileDialog.prototype, 'open_multiple', 'open_multiple_finish');

const STATUS_SECONDS = 60;
const RECONNECT_SECONDS = 2;
const HIDDEN_RECONNECT = 15; // Times slower while the window is closed
const NOTIFICATION_SECONDS = 10;
const NOTIFICATIONS = 3;
const RECORDING_START_SECONDS = 15; // Then it can be stopped in any case

// Below this width the two panes become one column. In px, because sp widths
// never match on displays that don't report a text size.
const NARROW = 'max-width: 620px';

const CSS = `
.phone-frame {
    border: 4px solid @window_fg_color;
    background-clip: padding-box;
    border-radius: 14px;
    background: linear-gradient(#2b4a94, #101c48);
    color: white;
    padding: 0;
}
.phone-frame:hover { filter: brightness(1.12); }

/* One rounded bar, with only the open tab filled in. */
.tabs { background: alpha(@window_fg_color, 0.07); border-radius: 99px; padding: 4px; }
.tabs button {
    background: none; box-shadow: none; border-radius: 99px;
    min-height: 32px; margin: 0; color: alpha(@window_fg_color, 0.7);
}
.tabs button:hover { color: @window_fg_color; }
.tabs button:checked { background: @accent_bg_color; color: @accent_fg_color; }

.app-grid { background: none; padding: 0 6px; }
.app-grid > child { border-radius: 12px; padding: 0; }
.app-star { min-width: 24px; min-height: 24px; padding: 0; margin: 2px; opacity: 0; }
.app-tile:hover .app-star, .app-star:focus-visible, .favourite .app-star { opacity: 1; }
.notification { padding: 6px 8px; }
.crumb { padding: 4px 6px; }
.copy-code { min-height: 22px; padding: 0 10px; border-radius: 99px; }
.photo-check {
    background: @accent_bg_color; color: @accent_fg_color;
    border-radius: 99px; padding: 4px; margin: 6px;
}
.bubble { background: alpha(@window_fg_color, 0.08); border-radius: 14px; padding: 8px 12px; }
.bubble.sent { background: @accent_bg_color; color: @accent_fg_color; }
`;

export const MainWindow = GObject.registerClass(class MainWindow extends Adw.ApplicationWindow {
    constructor(application) {
        super({application, title: APP_NAME, default_width: 860, default_height: 680});
        this.set_size_request(360, 420);
        this._phones = [];
        this._phone = null;
        this._notifications = [];
        this._windows = new Windows();

        this._alerts = new Alerts(application, {
            phone: () => this._phone,
            readNotifications: () => this._updateNotifications(),
            readStatus: () => this._updateStatus(),
            isWatched: () => this.visible && this.is_active && !this._narrow, // The list is in sight
            app: (id, label) => ({name: this._apps.nameOf(id) ?? label ?? id, icon: this._apps.iconOf(id)}),
            openApp: id => {
                this.present();
                this._open({id, name: this._apps.nameOf(id) ?? id});
            },
        });
        this._remote = new Remote(application, text => this._tell(text));
        this._phoneApp = new PhoneApp({
            onPaired: id => this._link(id),
            onFiles: paths => this._shared(paths),
            onText: text => this._sharedText(text),
            onCopy: text => {
                this._clipboardSync.copy(text);
                this._tell('Copied from your phone');
            },
            onProblem: text => this._tell(text),
        });
        this._links = new Map();
        this._linked = new Map();
        this._forwards = {};
        this._adbPhones = [];
        this._devices = [];
        this._debugging = new Debugging({
            link: id => this._links.get(id),
            find: id => this._adbPhones.find(phone => phone.id === id)?.serial,
            look: () => this._connect(true),
            onTurning: () => this._toast('Connecting to your phone…'),
        });
        Adb.useDebugging(this._debugging);
        const openFile = new Gio.SimpleAction({name: 'open-file', parameter_type: new GLib.VariantType('s')});
        openFile.connect('activate', (_action, path) => new Gtk.FileLauncher({
            file: Gio.File.new_for_path(path.unpack()),
        }).launch(null, null, null));
        application.add_action(openFile);
        this._clipboardSync = new ClipboardSync(this.get_clipboard());
        this._addActions();
        this._build();
        this._startTracking();

        this._statusTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, STATUS_SECONDS, () => {
            if (this.visible && this.is_active)
                this._updateStatus();
            return GLib.SOURCE_CONTINUE;
        });
        this._notificationTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, NOTIFICATION_SECONDS, () => {
            if (this.visible && this.is_active) {
                this._updateNotifications();
                if (this._tabs.visible_child_name === 'messages')
                    this._loadTab();
            }
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('notify::is-active', () => {
            if (this.is_active && this._tabWaits)
                this._loadTab();
            if (this.is_active && wasUpdated())
                this._banner.revealed = true;
        });
        this.connect('map', () => {
            this._updateStatus();
            this._updateNotifications();
        });
        this.connect('close-request', () => {
            this._recording?.stop();
            this._webcam?.stop();
            if (settings.alerts && !this._quitting) {
                this._stayInBackground();
                return true;
            }
            this._closed = true;
            this._alerts.watch(null);
            this._remote.close();
            this._links.forEach(link => link.stop());
            this._debugging.stop();
            this._clipboardSync.watch(null);
            GLib.source_remove(this._notificationTimer);
            GLib.source_remove(this._statusTimer);
            if (this._connectTimer)
                GLib.source_remove(this._connectTimer);
            this._tracker?.stop();
            return false;
        });
    }

    // --- Layout ---

    _build() {
        const css = new Gtk.CssProvider();
        css.load_from_string(CSS);
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

        const menu = new Gio.Menu();
        const quality = new Gio.Menu();
        quality.append('Smooth', 'win.quality::smooth');
        quality.append('Balanced', 'win.quality::balanced');
        quality.append('Sharp', 'win.quality::sharp');
        menu.append_section('Picture quality', quality);
        const options = new Gio.Menu();
        options.append('Turn phone screen off while open', 'win.screen-off');
        options.append('Show phone alerts on the desktop', 'win.alerts');
        options.append('Share the clipboard', 'win.clipboard');
        options.append('Pause music during calls', 'win.pause-music');
        options.append('Let the phone app control this computer', 'win.remote');
        options.append('Open when I log in', 'win.login');
        menu.append_section(null, options);
        const camera = new Gio.Menu();
        camera.append('Front camera', 'win.camera::front');
        camera.append('Back camera', 'win.camera::back');
        camera.append('Use the phone’s microphone too', 'win.microphone');
        menu.append_section('Webcam', camera);
        const tools = new Gio.Menu();
        tools.append('Add phone app…', 'win.phone-app');
        tools.append('Phone commands…', 'win.commands');
        tools.append('Install app file…', 'win.install');
        tools.append('Pair over Wi-Fi…', 'win.pair');
        tools.append('Refresh app list', 'win.refresh');
        tools.append(`About ${APP_NAME}`, 'win.about');
        tools.append('Quit', 'win.quit');
        menu.append_section(null, tools);

        const header = new Adw.HeaderBar();
        header.pack_end(new Gtk.MenuButton({
            icon_name: 'open-menu-symbolic', menu_model: menu, tooltip_text: 'Menu', primary: true,
        }));

        // Adw.StatusPage squeezes its text to the icon's width on libadwaita 1.5.
        this._statusIcon = new Gtk.Image({pixel_size: 96, css_classes: ['dim-label']});
        this._statusTitle = new Gtk.Label({css_classes: ['title-1']});
        this._statusText = new Gtk.Label({wrap: true, justify: Gtk.Justification.CENTER});
        const pairButton = new Gtk.Button({
            label: 'Pair over Wi-Fi', action_name: 'win.pair', halign: Gtk.Align.CENTER,
            css_classes: ['pill', 'suggested-action'],
        });
        const status = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 18, valign: Gtk.Align.CENTER,
            margin_start: 24, margin_end: 24,
        });
        for (const child of [this._statusIcon, this._statusTitle, this._statusText, pairButton])
            status.append(child);

        this._stack = new Gtk.Stack({transition_type: Gtk.StackTransitionType.CROSSFADE});
        this._stack.add_named(status, 'status');
        this._stack.add_named(this._buildPhonePage(), 'phone');

        const view = new Adw.ToolbarView({content: this._stack});
        view.add_top_bar(header);
        this._banner = new Adw.Banner({title: `${APP_NAME} was updated`, button_label: 'Restart', action_name: 'win.restart'});
        view.add_top_bar(this._banner);
        this._toasts = new Adw.ToastOverlay({child: view});
        this.content = this._toasts;

        // The Files tab takes its own drops, into the open folder.
        const drop = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
        drop.connect('drop', (_drop, list) => {
            this._dropped(list.get_files().map(file => file.get_path()).filter(Boolean));
            return true;
        });
        this._toasts.add_controller(drop);
    }

    _buildPhonePage() {
        const line = new Gtk.Separator({orientation: Gtk.Orientation.VERTICAL});
        const panel = this._buildPhonePanel();
        this._panes = new Gtk.Box();
        for (const child of [panel, line, this._buildTabs()])
            this._panes.append(child);

        // In a narrow window, stack the panes and keep only the essentials.
        const narrow = Adw.Breakpoint.new(Adw.BreakpointCondition.parse(NARROW));
        const setNarrow = isNarrow => {
            this._panes.orientation = isNarrow
                ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL;
            for (const widget of [line, this._frame, this._mediaRow, this._volumeRow, this._storageRow])
                widget.visible = !isNarrow;
            panel.max_content_height = isNarrow ? 240 : -1;
            panel.width_request = isNarrow ? -1 : 280;
            this._switcher.policy = isNarrow
                ? Adw.ViewSwitcherPolicy.NARROW : Adw.ViewSwitcherPolicy.WIDE;
            this._apps.setNarrow(isNarrow);
            if (this._phone) {
                this._showStatus();
                this._showNotifications();
            }
        };
        narrow.connect('apply', () => setNarrow(this._narrow = true));
        narrow.connect('unapply', () => setNarrow(this._narrow = false));
        this.add_breakpoint(narrow);
        return this._panes;
    }

    /** Left: the phone itself. */
    _buildPhonePanel() {
        this._picker = new Gtk.DropDown({
            model: new Gtk.StringList(), halign: Gtk.Align.CENTER, visible: false,
        });
        this._picker.connect('notify::selected', () => {
            const phone = this._phones[this._picker.selected];
            if (phone && !this._updatingPicker)
                this._selectPhone(phone);
        });

        this._frame = new Gtk.Button({
            child: new Gtk.Image({icon_name: 'media-playback-start-symbolic', pixel_size: 24}),
            action_name: 'win.open-phone', tooltip_text: 'Share screen live',
            halign: Gtk.Align.CENTER, width_request: 58, height_request: 108,
            css_classes: ['phone-frame'],
        });
        this._name = new Gtk.Label({
            css_classes: ['title-2'], ellipsize: Pango.EllipsizeMode.END,
        });
        this._details = new Gtk.Label({css_classes: ['dim-label']});
        const openButton = new Gtk.Button({
            label: 'Share screen live', action_name: 'win.open-phone', halign: Gtk.Align.CENTER,
            css_classes: ['pill', 'suggested-action'],
        });

        const tools = new Gtk.Grid({
            column_spacing: 6, row_spacing: 6, column_homogeneous: true, halign: Gtk.Align.CENTER,
        });
        [
            [Gtk.Button, 'Screenshot', 'camera-photo-symbolic', 'win.screenshot'],
            [Gtk.ToggleButton, 'Record', 'media-record-symbolic', 'win.record'],
            [Gtk.Button, 'Send files', 'document-send-symbolic', 'win.send'],
            [Gtk.Button, 'Send link', 'insert-link-symbolic', 'win.link'],
            [Gtk.ToggleButton, 'Webcam', 'camera-web-symbolic', 'win.webcam'],
            [Gtk.ToggleButton, 'Ring', 'alarm-symbolic', 'win.ring'],
            [Gtk.ToggleButton, 'Silent', 'notifications-disabled-symbolic', 'win.silent'],
            [Gtk.Button, 'Lock', 'system-lock-screen-symbolic', 'win.lock'],
        ].forEach(([Button, label, icon, action], i, {length}) => {
            const child = new Adw.ButtonContent({label, icon_name: icon});
            if (action === 'win.record')
                this._recordLabel = child;
            // One that is alone on its row goes in the middle.
            const alone = i === length - 1 && i % 2 === 0;
            tools.attach(new Button({
                child, action_name: action, css_classes: ['flat'],
                halign: alone ? Gtk.Align.CENTER : Gtk.Align.FILL,
            }), i % 2, Math.floor(i / 2), alone ? 2 : 1, 1);
        });

        this._mediaRow = new Gtk.Box({spacing: 6, halign: Gtk.Align.CENTER});
        for (const [key, icon, tooltip] of [
            ['previous', 'media-skip-backward-symbolic', 'Previous'],
            ['play-pause', 'media-playback-start-symbolic', 'Play or pause'],
            ['next', 'media-skip-forward-symbolic', 'Next'],
        ]) {
            const button = new Gtk.Button({
                icon_name: icon, tooltip_text: tooltip, css_classes: ['flat', 'circular'],
            });
            button.connect('clicked', () => this._phone.direct.pressMediaKey(key).catch(error => {
                logError(error);
                this._toast('The phone didn’t accept that');
            }));
            this._mediaRow.append(button);
        }

        this._volume = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({step_increment: 1, page_increment: 1}),
            round_digits: 0, hexpand: true, tooltip_text: 'Phone media volume',
        });
        // Only sent when the user moves it, unlike value-changed.
        this._volume.connect('change-value', (_scale, _type, value) => {
            this._changeVolume(Math.round(value));
            return false;
        });
        this._volumeRow = new Gtk.Box({spacing: 6});
        this._volumeRow.append(new Gtk.Image({icon_name: 'audio-volume-high-symbolic'}));
        this._volumeRow.append(this._volume);

        this._storageBar = new Gtk.ProgressBar();
        this._storageText = new Gtk.Label({css_classes: ['caption', 'dim-label']});
        this._storageRow = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        this._storageRow.append(this._storageBar);
        this._storageRow.append(this._storageText);

        this._notificationList = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this._notificationRow = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, visible: false,
        });
        this._notificationRow.append(new Gtk.Label({
            label: 'Notifications', xalign: 0, css_classes: ['heading'],
        }));
        this._notificationRow.append(this._notificationList);
        this._moreNotifications = moreButton(() => {
            this._allNotifications = !this._allNotifications;
            this._showNotifications();
        });
        this._notificationRow.append(this._moreNotifications);

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 12,
            margin_start: 18, margin_end: 18, margin_top: 6, margin_bottom: 12,
        });
        for (const child of [this._picker, this._frame, this._name, this._details,
            openButton, tools, this._mediaRow, this._volumeRow, this._storageRow, this._notificationRow])
            box.append(child);
        return new Gtk.ScrolledWindow({
            child: box, hscrollbar_policy: Gtk.PolicyType.NEVER, width_request: 280,
            hexpand: false, // Or the volume slider makes this pane grow
            propagate_natural_height: true,
        });
    }

    /** Right: what you are browsing. */
    _buildTabs() {
        const toast = (title, path) => this._toast(title, path);
        this._apps = new AppsTab(app => this._open(app), toast);
        this._messages = new MessagesTab(address => this._replyTo(address), toast);
        this._photos = new PhotosTab(toast);
        this._files = new FilesTab(toast);
        this._tabs = new Adw.ViewStack({vexpand: true});
        this._tabs.add_titled_with_icon(this._apps.widget, 'apps', 'Apps', 'view-app-grid-symbolic');
        this._tabs.add_titled_with_icon(this._messages.widget, 'messages', 'Messages', 'mail-unread-symbolic');
        this._tabs.add_titled_with_icon(this._photos.widget, 'photos', 'Photos', 'image-x-generic-symbolic');
        this._tabs.add_titled_with_icon(this._files.widget, 'files', 'Files', 'folder-symbolic');
        this._tabs.connect('notify::visible-child', () => this._loadTab());

        const pane = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, hexpand: true});
        this._switcher = new Adw.ViewSwitcher({
            stack: this._tabs, policy: Adw.ViewSwitcherPolicy.WIDE,
            halign: Gtk.Align.CENTER, margin_top: 8, margin_bottom: 6, css_classes: ['tabs'],
        });
        pane.append(this._switcher);
        pane.append(this._tabs);
        return pane;
    }

    /** Each tab only reads the phone while it is open. */
    _loadTab() {
        const tab = {
            apps: this._apps, messages: this._messages, photos: this._photos, files: this._files,
        }[this._tabs.visible_child_name];
        // Looking at a tab may turn debugging on, a phone that comes back may not.
        this._tabWaits = Boolean(tab && this._phone) && tab !== this._apps && !this._phone.isReady() && !this.is_active;
        if (tab && this._phone && !this._tabWaits)
            tab.load(this._phone).then(() => this._showNotifications()).catch(logError); // Now with app names
    }

    _addActions() {
        const add = (name, callback) => {
            const action = new Gio.SimpleAction({name});
            action.connect('activate', () => callback());
            this.add_action(action);
            return action;
        };
        this._phoneActions = [
            add('open-phone', () => this._open()),
            add('screenshot', () => this._screenshot()),
            add('send', () => this._sendFiles()),
            add('link', () => this._linkDialog()),
            add('lock', () => this._lock()),
            add('install', () => this._chooseApp()),
            add('refresh', () => this._apps.refresh()),
            add('phone-app', () => this._phoneAppDialog()),
        ];
        add('pair', () => this._pairDialog());
        add('commands', () => editCommands(this, () => this._remote.sendCommands()));
        add('about', () => this._about());
        add('restart', () => {
            openAgain();
            this.activate_action('win.quit', null);
        });
        add('quit', () => {
            this._quitting = true;
            this.close();
        });

        const login = Gio.SimpleAction.new_stateful('login', null, GLib.Variant.new_boolean(opensAtLogin()));
        login.connect('activate', () => {
            openAtLogin(!opensAtLogin());
            login.state = GLib.Variant.new_boolean(opensAtLogin());
        });
        this.add_action(login);

        const addSwitch = (name, apply) => {
            const action = Gio.SimpleAction.new_stateful(name, null, GLib.Variant.new_boolean(false));
            action.connect('activate', () => this._switch(action, apply));
            this.add_action(action);
            this._phoneActions.push(action);
            return action;
        };
        this._ring = addSwitch('ring', (phone, on) => phone.setRinging(on));
        this._silent = addSwitch('silent', (phone, on) => phone.setSilent(on));

        // Not one of the phone actions: it must still stop if the phone leaves.
        this._record = Gio.SimpleAction.new_stateful('record', null, GLib.Variant.new_boolean(false));
        this._record.connect('activate', () => this._toggleRecording());
        this.add_action(this._record);

        this._webcamAction = Gio.SimpleAction.new_stateful('webcam', null, GLib.Variant.new_boolean(false));
        this._webcamAction.connect('activate', () => this._toggleWebcam());
        this.add_action(this._webcamAction);

        for (const name of ['quality', 'camera']) {
            const choice = Gio.SimpleAction.new_stateful(name,
                new GLib.VariantType('s'), GLib.Variant.new_string(settings[name]));
            choice.connect('activate', (action, value) => {
                action.state = value;
                settings[name] = value.unpack();
                save();
            });
            this.add_action(choice);
        }

        for (const [name, setting] of [['screen-off', 'screenOff'], ['alerts', 'alerts'], ['microphone', 'microphone'],
            ['clipboard', 'clipboard'], ['pause-music', 'pauseMusic'], ['remote', 'remote']]) {
            const option = Gio.SimpleAction.new_stateful(name, null, GLib.Variant.new_boolean(settings[setting]));
            option.connect('activate', action => {
                settings[setting] = !settings[setting];
                action.state = GLib.Variant.new_boolean(settings[setting]);
                save();
                if (settings.alerts)
                    this._alerts.watch(this._phone);
                else
                    this._alerts.stop();
                this._clipboardSync.watch(settings.clipboard ? this._phone : null);
                if (!settings.remote)
                    this._remote.close();
            });
            this.add_action(option);
        }
    }

    /** Closing only hides the window, so that alerts still arrive. */
    _stayInBackground() {
        this.visible = false;
        if (settings.toldBackground)
            return;
        settings.toldBackground = true;
        save();
        const told = Gio.Notification.new(`${APP_NAME} is still running`);
        told.set_body('It shows your phone’s notifications and calls here. To stop it, choose Quit in its menu.');
        this.application.send_notification('background', told);
    }

    /** With a path, the message gets a button that opens that file. */
    _toast(title, path = null) {
        if (this._closed)
            return;
        const toast = new Adw.Toast({title, use_markup: false});
        if (path) {
            toast.button_label = 'Open';
            toast.connect('button-clicked', () => new Gtk.FileLauncher({
                file: Gio.File.new_for_path(path),
            }).launch(this, null, null));
        }
        this._toasts.add_toast(toast);
    }

    // --- Phones ---

    async _startTracking() {
        this._showNoPhone([]);
        try {
            await Adb.ensureServer();
            if (this._closed)
                return;
            this._tracker = new Adb.DeviceTracker(
                devices => this._onDevices(devices).catch(logError),
                error => this._showProblem(error));
            // Not right away: adb is making its own first attempt, and the phone
            // refuses one of two connections made at the same time.
            Object.keys(settings.phones).forEach(id => this._link(id));
            findPhones((service, address, port) => this._found(service, address, port));
            Gio.NetworkMonitor.get_default().connect('network-changed', () =>
                this._links.forEach(link => link.poke()));
            this._connectTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, RECONNECT_SECONDS, () => {
                this._reconnects = (this._reconnects ?? 0) + 1;
                if (this.visible || this._reconnects % HIDDEN_RECONNECT === 0)
                    this._connect();
                return GLib.SOURCE_CONTINUE;
            });
        } catch (error) {
            this._showProblem(error);
        }
    }

    /** Keeps an encrypted link with the app on this phone. */
    _link(id) {
        this._links.get(id)?.stop();
        const link = new PhoneLink(id, {
            onState: () => this._onLink(id, link),
            onEvent: event => {
                if (event === 'outbox')
                    this._phoneApp.fetch(link);
                else if (event === 'notification' && !settings.alerts)
                    this._updateNotifications();
            },
            onLine: line => this._remote.onLine(link, line),
            forward: async port => {
                if (!this._adbPhones.some(phone => phone.serial === id))
                    return null; // Not on a cable
                this._forwards[id] ??= await Adb.forward(id, port);
                return this._forwards[id];
            },
        });
        this._links.set(id, link);
    }

    _onLink(id, link) {
        if (link !== this._links.get(id) || this._closed)
            return;
        if (link.state === 'up') {
            const {name, sdk, address} = link.hello;
            Object.assign(settings.phones[id], {name, sdk, ...address && {address}});
            save();
            this._phoneApp.forget(id);
            this._debugging.watch(id);
            const isBack = this._linked.get(id)?.link === link;
            const phone = isBack ? this._linked.get(id) : {
                id, name, sdk, serial: serialOf(id), direct: link, link,
                isReady: () => this._adbPhones.some(other => other.id === id),
            };
            this._linked.set(id, phone);
            if (isBack && phone === this._phone) {
                this._updateStatus();
                this._updateNotifications(); // Some may have come in between
            }
            this._phoneApp.fetch(link); // What was shared while this computer was away
            this._phoneApp.update(phone);
        }
        this._choosePhone();
    }

    /** Phones get a new address now and then. */
    _found(service, address, port) {
        const id = Object.keys(settings.phones).find(key => settings.phones[key].service === service);
        if (this._closed)
            return;
        if (!id) {
            this._isNear = true; // The app is there, but has no key for us yet
            if (!this._phone)
                this._showNoPhone(this._devices);
            return;
        }
        Object.assign(settings.phones[id], {address, port});
        save();
        this._links.get(id)?.poke();
    }

    /** Looks for the paired phone on Wi-Fi, unless a phone is connected. */
    async _connect(isNeeded = false) {
        if (this._phone && !isNeeded || this._connecting)
            return;
        this._connecting = true;
        try {
            // A phone that is there but didn't answer only needs asking again.
            if (this._devices.some(device => device.state === 'device')) {
                await this._onDevices(this._devices);
                if (!isNeeded)
                    return;
            }
            // Discovery can miss a phone, so also try where it was last time.
            const found = (await Adb.findWireless()).map(phone => phone.address);
            await Adb.connect(found.length ? found : [settings.lastAddress].filter(Boolean));
        } catch (error) {
            logError(error);
        } finally {
            this._connecting = false;
        }
    }

    async _rememberAddress({serial}) {
        const address = /^[\d.]+:\d+$/.test(serial)
            ? serial
            : (await Adb.findWireless()).find(phone => phone.serial === serial)?.address;
        if (address && address !== settings.lastAddress) {
            settings.lastAddress = address;
            save();
        }
    }

    _setStatus(icon, title, text) {
        this._statusIcon.icon_name = icon;
        this._statusTitle.label = title;
        this._statusText.label = text;
    }

    _showProblem(error) {
        this._setStatus('dialog-warning-symbolic', 'adb isn’t running',
            `${error.message}. Run scripts/get-scrcpy.sh if it is missing, then reopen ${APP_NAME}.`);
        this._devices = this._adbPhones = [];
        this._selectPhone([...this._linked.values()].find(({link}) => link.state === 'up') ?? null); // Works without adb
    }

    async _onDevices(devices) {
        this._devices = devices;
        const update = this._update = Symbol('update');
        const ready = devices.filter(device => device.state === 'device');
        const results = await Promise.allSettled(ready.map(({serial}) => Adb.getInfo(serial)));
        if (this._closed || update !== this._update)
            return;

        // The same phone can be on USB and Wi-Fi: keep one, preferring USB.
        const phones = new Map();
        for (const {value, reason} of results) {
            if (reason)
                logError(reason, 'Reading phone details');
            if (value && (!phones.has(value.id) || value.serial === value.id))
                phones.set(value.id, value);
        }
        const before = this._adbPhones;
        this._adbPhones = [...phones.values()].map(phone =>
            ({...phone, direct: Adb.phoneOverAdb(phone.serial), isReady: () => true}));
        for (const id of Object.keys(this._forwards)) {
            if (!this._adbPhones.some(phone => phone.serial === id))
                delete this._forwards[id];
        }
        for (const phone of this._adbPhones) {
            if (!before.some(({id}) => id === phone.id))
                this._links.get(phone.id)?.poke();
        }
        this._choosePhone();
        // Recent apps are only read when it costs nothing.
        if (this._phone?.link && this._phone.isReady() && !before.some(({id}) => id === this._phone.id) &&
            this._tabs.visible_child_name === 'apps')
            this._loadTab();
    }

    /** Brings together the phones that are linked and those that only adb sees. */
    _choosePhone() {
        const phones = [...this._linked.values()].filter(({link}) => link.state === 'up');
        for (const phone of this._adbPhones) {
            const link = this._links.get(phone.id);
            if (link?.state === 'up' || link?.state === 'trying')
                continue;
            phones.push(phone);
            this._phoneApp.check(phone);
        }
        this._phones = phones;
        const current = this._phones.find(phone => phone.id === this._phone?.id) ??
            this._phones[0] ?? null;

        this._updatingPicker = true;
        this._picker.model = Gtk.StringList.new(this._phones.map(phone => phone.name));
        this._picker.selected = Math.max(0, this._phones.indexOf(current));
        this._picker.visible = this._phones.length > 1;
        this._updatingPicker = false;

        if (!current)
            this._showNoPhone(this._devices);
        this._selectPhone(current);
    }

    _showNoPhone(devices) {
        const waiting = devices.some(device => device.state === 'unauthorized');
        if (waiting) {
            this._setStatus('dialog-password-symbolic', 'Check your phone',
                'Unlock it and tap “Allow” on the debugging question.');
        } else if (this._isNear && !Object.keys(settings.phones).length) {
            this._setStatus('phone-symbolic', 'Your phone is here',
                `It only needs to connect once more. Open ${APP_NAME} on the phone and tap “Connect again”, or turn on Wireless debugging in Developer options. The rest goes by itself.`);
        } else if (Object.keys(settings.phones).length) {
            this._setStatus('phone-symbolic', `Looking for ${Object.values(settings.phones)[0].name}…`,
                `It connects by itself on the same Wi-Fi, or with a cable. If it doesn’t, open ${APP_NAME} on the phone and tap “Connect again”.`);
        } else {
            this._setStatus('phone-symbolic', 'No phone connected',
                'On your phone, open Settings → Developer options and turn on USB debugging, then plug it in. Or pair it over Wi-Fi.');
        }
        this._stack.visible_child_name = 'status';
    }

    _selectPhone(phone) {
        const changed = phone?.id !== this._phone?.id;
        const serialChanged = phone?.serial !== this._phone?.serial;
        if (phone && phone === this._phone)
            return;
        this._phone = phone;
        for (const action of this._phoneActions)
            action.enabled = Boolean(phone);
        this._stack.visible_child_name = phone ? 'phone' : 'status';
        this._alerts.watch(settings.alerts ? phone : null);
        this._clipboardSync.watch(settings.clipboard ? phone : null);
        if (!phone)
            return;

        this._name.label = phone.name;
        this._connection = phone.link?.isCable || phone.serial === phone.id ? 'USB' : 'Wi-Fi';
        if (changed) {
            this._status = null;
            this._notifications = [];
            this._allNotifications = false;
            this._showNotifications();
            this._ring.state = GLib.Variant.new_boolean(false);
        }
        this._showStatus();
        this._updateStatus();
        this._updateNotifications();
        if (!phone.link && this._connection === 'Wi-Fi')
            this._rememberAddress(phone).catch(logError);
        if (changed || serialChanged)
            this._loadTab();
    }

    async _updateStatus() {
        const phone = this._phone;
        if (!phone)
            return;
        try {
            const status = await phone.direct.getStatus();
            if (phone !== this._phone)
                return;
            this._status = status;
            this._showStatus();
            this._alerts.battery(status.battery);
        } catch {
            // The phone just left; the tracker updates the page.
        }
    }

    _showStatus() {
        const {battery, storage, volume, silent} = this._status ?? {};
        this._details.label = this._connection + (battery
            ? ` · Battery ${battery.level}%${battery.charging ? ', charging' : ''}` : '');

        this._silent.state = GLib.Variant.new_boolean(Boolean(silent));

        this._volumeRow.visible = Boolean(volume) && !this._narrow;
        if (volume && this._newVolume === undefined) {
            this._volume.adjustment.upper = volume.max;
            this._volume.set_value(volume.level);
        }

        this._storageRow.visible = Boolean(storage) && !this._narrow;
        if (storage) {
            const gb = bytes => Math.round(bytes / 1e9);
            this._storageBar.fraction = 1 - storage.free / storage.total;
            this._storageText.label = `${gb(storage.free)} GB free of ${gb(storage.total)} GB`;
        }
    }

    async _updateNotifications() {
        const phone = this._phone;
        if (!phone || (this._narrow && !settings.alerts))
            return;
        try {
            const notifications = await phone.direct.getNotifications();
            if (phone !== this._phone)
                return;
            this._alerts.notifications(notifications);
            // Rebuilding the same list would drop the keyboard focus.
            if (JSON.stringify(notifications) !== JSON.stringify(this._notifications)) {
                this._notifications = notifications;
                this._showNotifications();
            }
        } catch {
            // The phone just left; the tracker updates the page.
        }
    }

    _showNotifications() {
        for (let child; (child = this._notificationList.get_first_child());)
            this._notificationList.remove(child);
        const shown = this._allNotifications ? this._notifications : this._notifications.slice(0, NOTIFICATIONS);
        for (const {app, name: label, title, text, buttons} of shown) {
            const name = this._apps.nameOf(app) ?? label ?? app;
            const lines = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
            for (const [label, css] of [[name, ['caption', 'dim-label']], [title, ['heading']], [text, []]]) {
                if (label) {
                    lines.append(new Gtk.Label({
                        label: label.replaceAll('\n', ' '), css_classes: css, xalign: 0,
                        ellipsize: Pango.EllipsizeMode.END,
                    }));
                }
            }
            const button = new Gtk.Button({
                child: lines, css_classes: ['flat', 'notification'], tooltip_text: `Open ${name}`,
            });
            button.connect('clicked', () => this._open({id: app, name}));
            const reply = buttons?.find(({isReply}) => isReply);
            if (!reply) {
                this._notificationList.append(button);
                continue;
            }
            const row = new Gtk.Box({spacing: 2});
            button.hexpand = true;
            row.append(button);
            const answer = new Gtk.Button({
                icon_name: 'mail-reply-sender-symbolic', tooltip_text: 'Reply', css_classes: ['flat', 'circular'],
                valign: Gtk.Align.CENTER,
            });
            answer.connect('clicked', () => this._alerts.press({...reply, title, text, name}).catch(logError));
            row.append(answer);
            this._notificationList.append(row);
        }
        this._moreNotifications.visible = this._notifications.length > NOTIFICATIONS;
        this._moreNotifications.label = this._allNotifications
            ? 'Show less' : `Show more (${this._notifications.length - NOTIFICATIONS})`;
        this._notificationRow.visible = this._notifications.length > 0 && !this._narrow;
    }

    /** Sends one change at a time, so dragging doesn't queue up dozens. */
    async _changeVolume(level) {
        const sending = this._newVolume !== undefined;
        this._newVolume = Math.min(level, this._volume.adjustment.upper);
        if (sending)
            return;
        const {direct} = this._phone;
        try {
            let sent;
            while (sent !== this._newVolume) {
                sent = this._newVolume;
                await direct.setVolume(sent);
            }
        } catch (error) {
            logError(error);
            this._toast('Couldn’t change the volume');
        } finally {
            this._newVolume = undefined;
        }
    }

    // --- Actions ---

    async _open(app = null) {
        if (app && this._phone.sdk < 29) {
            this._toast('Separate app windows need Android 10 or newer');
            return;
        }
        try {
            const phone = this._phone;
            await Adb.onPhone(phone.serial, serial => this._windows.open({...phone, serial}, {
                app, quality: settings.quality, screenOff: settings.screenOff,
            }));
        } catch (error) {
            this._toast(error.message);
        }
    }

    /** Opens the conversation on the phone, and the phone's screen to type in. */
    async _replyTo(address) {
        try {
            await Adb.openChat(this._phone.serial, address);
            await this._open();
        } catch (error) {
            logError(error);
            this._toast('Couldn’t open the conversation on the phone');
        }
    }

    /** Flips a phone setting, and flips it back if the phone refuses. */
    async _switch(action, apply) {
        const on = !action.state.unpack();
        action.state = GLib.Variant.new_boolean(on);
        try {
            await apply(this._phone.direct, on);
            if (action === this._silent && this._status)
                this._status.silent = on;
        } catch (error) {
            logError(error);
            action.state = GLib.Variant.new_boolean(!on);
            this._toast('The phone didn’t accept that');
        }
    }

    async _screenshot() {
        try {
            const path = await Adb.takeScreenshot(this._phone.serial);
            this._toast(`Saved ${GLib.path_get_basename(path)} in Pictures`, path);
        } catch (error) {
            this._toast(error.message);
        }
    }

    async _toggleRecording() {
        if (this._recording) {
            this._recording.stop();
            return;
        }
        const phone = this._phone;
        if (!phone || this._record.state.unpack())
            return;
        this._showRecording('Starting…');
        const {application} = this; // Gone from the window once it is closed
        application.hold(); // Closing the window must not cut off the file
        let path = null;
        try {
            await Adb.wake(phone.serial); // A dark screen records nothing
            if (this._closed)
                return;
            let recording;
            await Adb.onPhone(phone.serial, serial => {
                recording = this._recording = new Recording({...phone, serial}, settings.quality);
                ({path} = recording);
                this._timeRecording(recording);
                return recording.done;
            });
            if (recording.started)
                this._toast(`Saved ${GLib.path_get_basename(path)} in Videos`, path);
            else
                this._toast('Nothing was recorded. Please try again.');
        } catch (error) {
            logError(error);
            // What was recorded before the phone left is still worth keeping.
            if (this._recording?.started)
                this._toast('Recording stopped early', path);
            else
                this._toast(`Couldn’t record: ${error.message}`);
        } finally {
            if (path && !this._recording.started)
                GLib.unlink(path); // scrcpy leaves an empty file
            this._recording = null;
            this._showRecording(null);
            application.release();
        }
    }

    /** Shows how long it has been recording, once it really is. */
    _timeRecording(recording) {
        const asked = GLib.get_monotonic_time();
        let from = null;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            if (recording !== this._recording || this._closed)
                return GLib.SOURCE_REMOVE;
            const now = GLib.get_monotonic_time();
            if (from === null && (recording.started || now - asked > RECORDING_START_SECONDS * 1e6))
                from = now;
            if (from !== null) {
                const seconds = Math.floor((now - from) / 1e6);
                this._showRecording(`Stop ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    /** With null when not recording. */
    _showRecording(label) {
        if (this._closed)
            return;
        const stoppable = Boolean(label?.startsWith('Stop'));
        this._record.state = GLib.Variant.new_boolean(label !== null);
        this._record.enabled = label === null || stoppable;
        this._recordLabel.label = label ?? 'Record';
        this._recordLabel.icon_name = stoppable ? 'media-playback-stop-symbolic' : 'media-record-symbolic';
    }

    async _toggleWebcam() {
        if (this._webcam) {
            this._webcam.stop();
            return;
        }
        const phone = this._phone;
        if (!phone || this._webcamAction.state.unpack())
            return;
        if (phone.sdk < 31) {
            this._toast('The webcam needs Android 12 or newer');
            return;
        }
        this._webcamAction.state = GLib.Variant.new_boolean(true);
        let microphone = null;
        try {
            const device = await webcamDevice();
            if (this._closed)
                return;
            if (settings.microphone) {
                try {
                    microphone = new Microphone();
                } catch (error) {
                    logError(error); // The camera still works
                }
            }
            await Adb.onPhone(phone.serial, serial => {
                this._webcam = new Webcam({...phone, serial}, device, settings.camera, microphone);
                this._toast(microphone
                    ? `Webcam on. In your call, choose “${APP_NAME}” as the camera and “${APP_NAME} microphone” as the microphone.`
                    : `Webcam on. Choose “${APP_NAME}” as the camera in your call.`);
                return this._webcam.done;
            });
            this._toast('Webcam off');
        } catch (error) {
            logError(error);
            this._toast(`Webcam stopped: ${error.message}`);
        } finally {
            microphone?.stop();
            this._webcam = null;
            this._webcamAction.state = GLib.Variant.new_boolean(false);
        }
    }

    async _lock() {
        try {
            await Adb.lock(this._phone.serial);
            this._toast('Phone locked');
        } catch (error) {
            logError(error);
            this._toast('Couldn’t lock the phone');
        }
    }

    _linkDialog() {
        const entry = new Gtk.Entry({
            placeholder_text: 'https://', input_purpose: Gtk.InputPurpose.URL, activates_default: true,
        });
        const dialog = new Adw.AlertDialog({
            heading: 'Open a link on your phone', extra_child: entry,
            default_response: 'open', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('open', 'Open on phone');
        dialog.set_response_appearance('open', Adw.ResponseAppearance.SUGGESTED);
        const check = () => dialog.set_response_enabled('open', Boolean(webLink(entry.text)));
        entry.connect('changed', check);
        check();
        // A link you just copied is most likely the one to send.
        const clipboard = this.get_clipboard();
        clipboard.read_text_async(null, (_clipboard, result) => {
            try {
                const link = webLink(clipboard.read_text_finish(result) ?? '');
                if (link && !entry.text)
                    entry.text = link;
            } catch {
                // Nothing copied, or not text.
            }
        });
        dialog.connect('response', (_dialog, response) => {
            if (response === 'open')
                this._openLink(webLink(entry.text));
        });
        dialog.present(this);
        entry.grab_focus();
        return {dialog, entry};
    }

    async _openLink(link) {
        try {
            await Adb.wake(this._phone.serial);
            await Adb.openLink(this._phone.serial, link);
            this._toast('Opened on the phone');
        } catch (error) {
            logError(error);
            this._toast('Couldn’t open the link on the phone');
        }
    }

    async _chooseApp() {
        const filter = new Gtk.FileFilter({name: 'Android apps (.apk)'});
        filter.add_suffix('apk');
        try {
            const file = await new Gtk.FileDialog({
                title: 'Install app file', default_filter: filter,
            }).open(this, null);
            this._installDialog([file.get_path()]);
        } catch {
            // Cancelled
        }
    }

    /** Files dropped on the window: apps can be installed, others are sent. */
    _dropped(paths) {
        if (!this._phone || !paths.length)
            return;
        const isApp = path => path.toLowerCase().endsWith('.apk');
        const apps = paths.filter(isApp);
        const files = paths.filter(path => !isApp(path));
        if (apps.length)
            this._installDialog(apps);
        if (files.length)
            this._sendPaths(files);
    }

    _installDialog(paths) {
        const names = paths.map(path => GLib.path_get_basename(path)).join('\n');
        const dialog = new Adw.AlertDialog({
            heading: `Install on ${this._phone.name}?`,
            body: `${names}\n\nOnly install apps from someone you trust.`,
            default_response: 'install', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('install', 'Install');
        dialog.set_response_appearance('install', Adw.ResponseAppearance.SUGGESTED);
        dialog.connect('response', (_dialog, response) => {
            if (response === 'install')
                this._install(paths);
        });
        dialog.present(this);
        return dialog;
    }

    _phoneAppDialog() {
        const dialog = new Adw.AlertDialog({
            heading: `Add ${APP_NAME} to ${this._phone.name}?`,
            body: `A small app that connects the phone to this computer over an encrypted link. Wireless debugging is then only on while you use the screen or files.\n\nIt also sends files, links and text from the Share menu, and controls this computer. It is optional and only talks to this computer. You can remove it like any other app.`,
            default_response: 'add', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('add', 'Add');
        dialog.set_response_appearance('add', Adw.ResponseAppearance.SUGGESTED);
        dialog.connect('response', (_dialog, response) => {
            if (response === 'add')
                this._addPhoneApp();
        });
        dialog.present(this);
        return dialog;
    }

    async _addPhoneApp() {
        this._toast('Adding the phone app…');
        try {
            await this._phoneApp.add(this._phone);
            this._toast('The phone app is ready');
        } catch (error) {
            logError(error);
            const reason = error.message.match(/INSTALL_\w+/)?.[0];
            this._toast(`Couldn’t add the phone app${reason ? `: ${reason}` : ''}`);
        }
    }

    /** Tells it in the window, or on the desktop when that isn't in front. */
    _tell(text, path = null) {
        if (this.visible && this.is_active) {
            this._toast(text, path);
            return;
        }
        const told = Gio.Notification.new(text);
        if (path) {
            told.set_body('Click to open');
            told.set_default_action_and_target('app.open-file', GLib.Variant.new_string(path));
        }
        this.application.send_notification('shared', told);
    }

    /** Files that came from the phone's Share menu. */
    _shared(paths) {
        const name = GLib.path_get_basename(paths[0]);
        if (paths.length === 1)
            this._tell(`Got ${name} from your phone`, paths[0]);
        else
            this._tell(`Got ${paths.length} files from your phone`, GLib.path_get_dirname(paths[0]));
    }

    /** Links open at once, other text is ready to paste. */
    _sharedText(text) {
        if (/^https?:\/\/\S+$/i.test(text.trim())) {
            this._openHere(text.trim());
            return;
        }
        this.get_clipboard().set(text);
        this._tell('Text from your phone is copied');
    }

    _openHere(link) {
        Gio.AppInfo.launch_default_for_uri(link, null);
    }

    async _install(paths) {
        const {serial} = this._phone;
        let installed = 0;
        for (const path of paths) {
            const name = GLib.path_get_basename(path);
            this._toast(`Installing ${name}…`);
            try {
                await Adb.installApp(serial, path);
                this._toast(`Installed ${name}`);
                installed++;
            } catch (error) {
                logError(error);
                const reason = error.message.match(/INSTALL_\w+/)?.[0];
                this._toast(`Couldn’t install ${name}${reason ? `: ${reason}` : ''}`);
            }
        }
        if (installed && this._phone)
            await this._apps.refresh();
    }

    async _sendFiles() {
        let files;
        try {
            files = await new Gtk.FileDialog({title: 'Send files'}).open_multiple(this, null);
        } catch {
            return; // Cancelled
        }
        await this._sendPaths(Array.from({length: files.get_n_items()},
            (_, i) => files.get_item(i).get_path()));
    }

    async _sendPaths(paths) {
        const {direct, serial} = this._phone;
        try {
            for (const path of paths) {
                this._toast(`Sending ${GLib.path_get_basename(path)}…`);
                await (GLib.file_test(path, GLib.FileTest.IS_DIR) ? Adb.sendFile(serial, path) : direct.sendFile(path));
            }
            this._toast('Sent to the phone’s Download folder');
        } catch (error) {
            logError(error);
            this._toast('Couldn’t send the file');
        }
    }

    _about() {
        const dialog = new Adw.AboutDialog({
            application_name: APP_NAME,
            application_icon: APP_ID,
            version: VERSION,
            comments: 'See and control your Android phone from Linux.',
            developer_name: 'Kushal Shah',
            copyright: '© 2026 Kushal Shah',
            license_type: Gtk.License.MIT_X11,
            website: 'https://github.com/kushalshah0/palmdeck',
            issue_url: 'https://github.com/kushalshah0/palmdeck/issues',
        });
        dialog.add_link('GitHub', 'https://github.com/kushalshah0');
        dialog.add_link('Portfolio', 'https://kushal.is-a.dev');
        dialog.add_legal_section('scrcpy', '© Genymobile and Romain Vimont', Gtk.License.APACHE_2_0, null);
        dialog.present(this);
        return dialog;
    }

    _pairDialog() {
        const prefix = Adb.localPrefix();
        const entry = properties => new Gtk.Entry({
            input_purpose: Gtk.InputPurpose.DIGITS, xalign: 0.5, activates_default: true,
            ...properties,
        });
        const caption = label => new Gtk.Label({
            label, xalign: 0, css_classes: ['caption-heading', 'dim-label'],
        });

        // One line, laid out like the address on the phone: 192.168.1.42:41001
        const prefixLabel = new Gtk.Label({label: prefix, css_classes: ['numeric']});
        const host = entry({
            placeholder_text: prefix ? '42' : '192.168.1.42', width_chars: 4, hexpand: true,
        });
        const port = entry({placeholder_text: '41001', width_chars: 6, max_length: 5});
        const addressRow = new Gtk.Box({spacing: 6});
        for (const child of [prefixLabel, host, new Gtk.Label({label: ':'}), port])
            addressRow.append(child);

        const code = entry({
            placeholder_text: '000000', max_length: 6, css_classes: ['title-2', 'numeric'],
        });

        const spinner = new Gtk.Spinner({spinning: true});
        const found = new Gtk.Label({
            label: 'Looking for your phone…', css_classes: ['dim-label'],
        });
        const searchRow = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER, margin_top: 6});
        searchRow.append(spinner);
        searchRow.append(found);

        const form = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        code.margin_bottom = addressRow.margin_bottom = 6;
        for (const child of [caption('IP address and port'), addressRow,
            caption('Pairing code'), code, searchRow])
            form.append(child);

        const dialog = new Adw.AlertDialog({
            heading: 'Pair over Wi-Fi',
            body: 'On your phone: Developer options → Wireless debugging → Pair device with pairing code.',
            extra_child: form,
            default_response: 'pair',
            close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('pair', 'Pair');
        dialog.set_response_appearance('pair', Adw.ResponseAppearance.SUGGESTED);

        const setAddress = (ip, portText) => {
            host.text = prefix && ip.startsWith(prefix) ? ip.slice(prefix.length) : ip;
            port.text = portText;
        };
        const address = () => pairingAddress(prefix, host.text.trim(), port.text.trim());
        const check = () => {
            // Typing a full IP replaces the network part.
            prefixLabel.visible = Boolean(prefix) && !host.text.includes('.');
            dialog.set_response_enabled('pair',
                Boolean(address()) && /^\d{6}$/.test(code.text.trim()));
        };
        for (const box of [host, port, code])
            box.connect('changed', check);
        host.connect('changed', () => {
            // Typing or pasting "42:41001" moves on to the port.
            const [ip, portText] = host.text.trim().split(':');
            if (portText === undefined)
                return;
            setAddress(ip, portText || port.text);
            port.grab_focus();
            port.set_position(-1);
        });
        check();

        // Fill in the address by itself once the phone shows its code.
        const search = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            Adb.findPairing().then(service => {
                if (!service || !spinner.visible)
                    return;
                spinner.visible = false;
                found.label = 'Found your phone. Just type the code.';
                setAddress(...service.split(':'));
                code.grab_focus();
            }).catch(logError);
            return GLib.SOURCE_CONTINUE;
        });
        dialog.connect('closed', () => GLib.source_remove(search));
        dialog.connect('response', (_dialog, response) => {
            if (response === 'pair')
                this._pair(address(), code.text.trim());
        });
        dialog.present(this);
        host.grab_focus();
        return {dialog, prefix, host, port, code, found};
    }

    async _pair(address, code) {
        this._toast('Pairing…');
        try {
            await Adb.pair(address, code);
            this._toast('Paired. Connecting…');
        } catch (error) {
            logError(error);
            this._toast('Pairing failed. Check the code and try again.');
        }
    }
});
