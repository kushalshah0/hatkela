import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gdk from 'gi://Gdk?version=4.0';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {AppsTab} from './apps.js';
import {APP_ID, APP_NAME, VERSION} from './config.js';
import {FilesTab} from './files.js';
import {MessagesTab} from './messages.js';
import {moreButton} from './more.js';
import {pairingAddress} from './parse.js';
import {PhotosTab} from './photos.js';
import {Recording, Windows} from './scrcpy.js';
import {save, settings} from './settings.js';

Gio._promisify(Gtk.FileDialog.prototype, 'open_multiple', 'open_multiple_finish');

const STATUS_SECONDS = 60;
const RECONNECT_SECONDS = 2;
const NOTIFICATION_SECONDS = 10;
const NOTIFICATIONS = 3;

// Below this width the two panes become one column. In px, because sp widths
// never match on displays that don't report a text size.
const NARROW = 'max-width: 620px';

const CSS = `
.phone-frame {
    border: 5px solid @window_fg_color;
    background-clip: padding-box;
    border-radius: 20px;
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

        this._addActions();
        this._build();
        this._startTracking();

        this._statusTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, STATUS_SECONDS, () => {
            if (this.is_active)
                this._updateStatus();
            return GLib.SOURCE_CONTINUE;
        });
        this._notificationTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, NOTIFICATION_SECONDS, () => {
            if (this.is_active) {
                this._updateNotifications();
                if (this._tabs.visible_child_name === 'messages')
                    this._loadTab();
            }
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('close-request', () => {
            this._closed = true;
            GLib.source_remove(this._notificationTimer);
            GLib.source_remove(this._statusTimer);
            if (this._connectTimer)
                GLib.source_remove(this._connectTimer);
            this._tracker?.stop();
            this._recording?.stop();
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
        menu.append_section(null, options);
        const tools = new Gio.Menu();
        tools.append('Pair over Wi-Fi…', 'win.pair');
        tools.append('Refresh app list', 'win.refresh');
        tools.append(`About ${APP_NAME}`, 'win.about');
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
        this._toasts = new Adw.ToastOverlay({child: view});
        this.content = this._toasts;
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
            for (const widget of [line, this._frame, this._volumeRow, this._storageRow])
                widget.visible = !isNarrow;
            panel.vscrollbar_policy = isNarrow ? Gtk.PolicyType.NEVER : Gtk.PolicyType.AUTOMATIC;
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
            child: new Gtk.Image({icon_name: 'media-playback-start-symbolic', pixel_size: 32}),
            action_name: 'win.open-phone', tooltip_text: 'Share screen live',
            halign: Gtk.Align.CENTER, width_request: 96, height_request: 184,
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
            [Gtk.ToggleButton, 'Ring', 'alarm-symbolic', 'win.ring'],
            [Gtk.ToggleButton, 'Silent', 'notifications-disabled-symbolic', 'win.silent'],
        ].forEach(([Button, label, icon, action], i) => {
            const child = new Adw.ButtonContent({label, icon_name: icon});
            if (action === 'win.record')
                this._recordLabel = child;
            // The fifth one is alone on its row, so it goes in the middle.
            tools.attach(new Button({
                child, action_name: action, css_classes: ['flat'],
                halign: i === 4 ? Gtk.Align.CENTER : Gtk.Align.FILL,
            }), i % 2, Math.floor(i / 2), i === 4 ? 2 : 1, 1);
        });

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
            openButton, tools, this._volumeRow, this._storageRow, this._notificationRow])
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
        this._messages = new MessagesTab(address => this._replyTo(address));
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
        if (tab && this._phone)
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
            add('refresh', () => this._apps.refresh()),
        ];
        add('pair', () => this._pairDialog());
        add('about', () => this._about());

        const addSwitch = (name, apply) => {
            const action = Gio.SimpleAction.new_stateful(name, null, GLib.Variant.new_boolean(false));
            action.connect('activate', () => this._switch(action, apply));
            this.add_action(action);
            this._phoneActions.push(action);
            return action;
        };
        this._ring = addSwitch('ring', Adb.setRinging);
        this._silent = addSwitch('silent', Adb.setSilent);

        // Not one of the phone actions: it must still stop if the phone leaves.
        this._record = Gio.SimpleAction.new_stateful('record', null, GLib.Variant.new_boolean(false));
        this._record.connect('activate', () => this._toggleRecording());
        this.add_action(this._record);

        const quality = Gio.SimpleAction.new_stateful('quality',
            new GLib.VariantType('s'), GLib.Variant.new_string(settings.quality));
        quality.connect('activate', (action, value) => {
            action.state = value;
            settings.quality = value.unpack();
            save();
        });
        this.add_action(quality);

        const screenOff = Gio.SimpleAction.new_stateful('screen-off', null,
            GLib.Variant.new_boolean(settings.screenOff));
        screenOff.connect('activate', action => {
            settings.screenOff = !settings.screenOff;
            action.state = GLib.Variant.new_boolean(settings.screenOff);
            save();
        });
        this.add_action(screenOff);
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
            this._connectTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, RECONNECT_SECONDS, () => {
                this._connect();
                return GLib.SOURCE_CONTINUE;
            });
        } catch (error) {
            this._showProblem(error);
        }
    }

    /** Looks for the paired phone on Wi-Fi, unless a phone is connected. */
    async _connect() {
        if (this._phone || this._connecting)
            return;
        this._connecting = true;
        try {
            // A phone that is there but didn't answer only needs asking again.
            if (this._devices?.some(device => device.state === 'device')) {
                await this._onDevices(this._devices);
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
        this._selectPhone(null);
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
        this._phones = [...phones.values()];
        const current = this._phones.find(phone => phone.id === this._phone?.id) ??
            this._phones[0] ?? null;

        this._updatingPicker = true;
        this._picker.model = Gtk.StringList.new(this._phones.map(phone => phone.name));
        this._picker.selected = Math.max(0, this._phones.indexOf(current));
        this._picker.visible = this._phones.length > 1;
        this._updatingPicker = false;

        if (!current)
            this._showNoPhone(devices);
        this._selectPhone(current);
    }

    _showNoPhone(devices) {
        const waiting = devices.some(device => device.state === 'unauthorized');
        if (waiting) {
            this._setStatus('dialog-password-symbolic', 'Check your phone',
                'Unlock it and tap “Allow” on the debugging question.');
        } else {
            this._setStatus('phone-symbolic', 'No phone connected',
                'On your phone, open Settings → Developer options and turn on USB debugging, then plug it in. Or pair it over Wi-Fi.');
        }
        this._stack.visible_child_name = 'status';
    }

    _selectPhone(phone) {
        const changed = phone?.id !== this._phone?.id;
        const serialChanged = phone?.serial !== this._phone?.serial;
        this._phone = phone;
        for (const action of this._phoneActions)
            action.enabled = Boolean(phone);
        this._stack.visible_child_name = phone ? 'phone' : 'status';
        if (!phone)
            return;

        this._name.label = phone.name;
        this._connection = phone.serial === phone.id ? 'USB' : 'Wi-Fi';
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
        if (this._connection === 'Wi-Fi')
            this._rememberAddress(phone).catch(logError);
        if (changed || serialChanged)
            this._loadTab();
    }

    async _updateStatus() {
        const phone = this._phone;
        if (!phone)
            return;
        try {
            const status = await Adb.getStatus(phone.serial);
            if (phone !== this._phone)
                return;
            this._status = status;
            this._showStatus();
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
        if (!phone || this._narrow)
            return;
        try {
            const notifications = await Adb.getNotifications(phone.serial);
            if (phone !== this._phone)
                return;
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
        for (const {app, title, text} of shown) {
            const name = this._apps.nameOf(app) ?? app;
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
            this._notificationList.append(button);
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
        const {serial} = this._phone;
        try {
            let sent;
            while (sent !== this._newVolume) {
                sent = this._newVolume;
                await Adb.setVolume(serial, sent);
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
            await this._windows.open(this._phone, {
                app, quality: settings.quality, screenOff: settings.screenOff,
            });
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
            await apply(this._phone.serial, on);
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
        this._showRecording(true);
        let path = null;
        try {
            await Adb.wake(phone.serial); // A dark screen records nothing
            if (this._closed)
                return;
            this._recording = new Recording(phone, settings.quality);
            ({path} = this._recording);
            await this._recording.done;
            this._toast(`Saved ${GLib.path_get_basename(path)} in Videos`, path);
        } catch (error) {
            logError(error);
            // What was recorded before the phone left is still worth keeping.
            if (path && GLib.file_test(path, GLib.FileTest.EXISTS))
                this._toast('Recording stopped early', path);
            else
                this._toast(`Couldn’t record: ${error.message}`);
        } finally {
            this._recording = null;
            this._showRecording(false);
        }
    }

    _showRecording(on) {
        this._record.state = GLib.Variant.new_boolean(on);
        this._recordLabel.label = on ? 'Stop' : 'Record';
        this._recordLabel.icon_name = on ? 'media-playback-stop-symbolic' : 'media-record-symbolic';
    }

    async _sendFiles() {
        const {serial} = this._phone;
        let files;
        try {
            files = await new Gtk.FileDialog({title: 'Send files'}).open_multiple(this, null);
        } catch {
            return; // Cancelled
        }
        try {
            for (let i = 0; i < files.get_n_items(); i++) {
                const file = files.get_item(i);
                this._toast(`Sending ${file.get_basename()}…`);
                await Adb.sendFile(serial, file.get_path());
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
