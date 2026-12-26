import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {clearCopies, showPreview} from './preview.js';

const INTERNAL = {name: 'Internal storage', path: '/sdcard', space: null};
const FOUND = 200; // Search results shown at most
const EMPTY = 'This folder is empty. Drop files here to send them.';

const FileItem = GObject.registerClass(class FileItem extends GObject.Object {
    constructor(file) {
        super();
        this.file = file;
    }
});

/** Browses the phone's storage, memory card and USB drives. Clicking a file shows it. */
export class FilesTab {
    constructor(toast) {
        this._toast = toast;
        this._storages = [INTERNAL];
        this._storage = INTERNAL;
        this._path = INTERNAL.path;
        this._files = [];
        this._query = '';
        this._found = null; // All results, once the phone has answered
        this._model = new Gio.ListStore({item_type: FileItem.$gtype});

        this._history = []; // Where Back leads, the latest last
        this._back = new Gtk.Button({
            icon_name: 'go-previous-symbolic', tooltip_text: 'Back (Alt+Left)', css_classes: ['flat'],
        });
        this._back.connect('clicked', () => this._goBack());
        // The open folder and those above it, each one a button.
        this._crumbs = new Gtk.Box();
        const crumbs = new Gtk.ScrolledWindow({
            child: this._crumbs, hexpand: true,
            hscrollbar_policy: Gtk.PolicyType.EXTERNAL, vscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        crumbs.hadjustment.connect('changed', end => (end.value = end.upper)); // Keeps the open folder in sight
        this._hint = new Gtk.Label({label: 'Drop files here to send', css_classes: ['caption', 'dim-label']});
        this._storageList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE, css_classes: ['navigation-sidebar'],
        });
        this._storageList.connect('row-activated', (_list, row) => {
            this._storageMenu.popdown();
            this._go(this._storages[row.get_index()].path);
        });
        this._storageMenu = new Gtk.MenuButton({
            icon_name: 'drive-harddisk-symbolic', always_show_arrow: true,
            popover: new Gtk.Popover({child: this._storageList}), tooltip_text: 'Choose a storage',
            css_classes: ['flat'],
        });
        const bar = new Gtk.Box({
            spacing: 6, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
        });
        for (const child of [this._back, this._storageMenu, crumbs, this._hint])
            bar.append(child);

        this._search = new Gtk.SearchEntry({
            search_delay: 400, margin_start: 12, margin_end: 12, margin_bottom: 6,
        });
        this._search.connect('search-changed', () => this._find());
        this._search.connect('stop-search', () => (this._search.text = ''));

        this._note = new Gtk.Label({
            css_classes: ['caption', 'dim-label'], visible: false, margin_top: 6, margin_bottom: 6,
        });
        this._message = new Gtk.Label({css_classes: ['dim-label'], wrap: true});
        this._stack = new Gtk.Stack({vexpand: true});
        this._stack.add_named(this._message, 'message');
        this._stack.add_named(new Gtk.ScrolledWindow({
            child: this._buildList(), hscrollbar_policy: Gtk.PolicyType.NEVER,
        }), 'files');

        this.widget = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this.widget.append(bar);
        this.widget.append(this._search);
        this.widget.append(this._stack);
        this.widget.append(this._note);
        this._showStorages();
        clearCopies();

        const drop = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
        drop.connect('drop', (_drop, list) => {
            this.send(list.get_files().map(file => file.get_path()).filter(Boolean));
            return true;
        });
        this.widget.add_controller(drop);

        const mouseBack = new Gtk.GestureClick({button: 8});
        mouseBack.connect('pressed', () => this._goBack());
        this.widget.add_controller(mouseBack);
        const keys = new Gtk.ShortcutController({scope: Gtk.ShortcutScope.GLOBAL});
        for (const [key, action] of [
            ['<Alt>Left', () => this._goBack()],
            ['<Alt>Up', () => this._goUp()],
            ['<Control>f', () => this._search.grab_focus()],
        ]) {
            keys.add_shortcut(new Gtk.Shortcut({
                trigger: Gtk.ShortcutTrigger.parse_string(key),
                action: Gtk.CallbackAction.new(() => {
                    if (!this.widget.get_mapped()) // Another tab is open
                        return false;
                    action();
                    return true;
                }),
            }));
        }
        this.widget.add_controller(keys);
    }

    _buildList() {
        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => {
            const row = new Gtk.Box({
                spacing: 12, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
            });
            row.append(new Gtk.Image());
            const text = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER, hexpand: true,
            });
            text.append(new Gtk.Label({xalign: 0, ellipsize: Pango.EllipsizeMode.MIDDLE}));
            text.append(new Gtk.Label({
                xalign: 0, ellipsize: Pango.EllipsizeMode.START, css_classes: ['caption', 'dim-label'],
            }));
            row.append(text);
            row.append(new Gtk.Label({css_classes: ['caption', 'dim-label', 'numeric']}));
            item.child = row;
        });
        factory.connect('bind', (_factory, {child, item: {file}}) => {
            const icon = child.get_first_child();
            if (file.folder)
                icon.icon_name = 'folder-symbolic';
            else
                icon.gicon = Gio.content_type_get_symbolic_icon(Gio.content_type_guess(file.name, null)[0]);
            const name = icon.get_next_sibling().get_first_child();
            name.label = file.name;
            // Search results from other folders say where they are.
            const folder = file.path.slice(0, file.path.lastIndexOf('/'));
            const where = name.get_next_sibling();
            where.visible = folder !== this._path;
            where.label = folder.slice(this._path.length + 1);
            child.get_last_child().label = file.folder ? '' : GLib.format_size(file.size);
        });
        const list = new Gtk.ListView({
            model: new Gtk.NoSelection({model: this._model}), factory,
            single_click_activate: true, css_classes: ['navigation-sidebar'],
        });
        this._view = list;
        list.connect('activate', (_list, position) => {
            const {file} = this._model.get_item(position);
            if (file.folder)
                this._go(file.path);
            else
                showPreview(this.widget, this._phone.serial, file, () => this._save(file.path));
        });
        return list;
    }

    async load(phone) {
        if (phone.id !== this._phone?.id) {
            this._storages = [INTERNAL];
            this._path = null;
            this._history = [];
        }
        this._phone = phone;
        await Promise.all([this._go(this._path ?? INTERNAL.path), this._readStorages()]);
    }

    async _readStorages() {
        const phone = this._phone;
        try {
            const storages = await Adb.listStorages(phone.serial);
            if (phone !== this._phone)
                return;
            this._storages = storages;
            const open = storages.find(({path}) => path === this._storage.path);
            this._showStorages();
            if (!open) { // The card or drive was taken out.
                await this._go(INTERNAL.path);
                this._history = [];
                this._back.sensitive = false;
            }
        } catch (error) {
            logError(error);
        }
    }

    _showStorages() {
        this._storageList.remove_all();
        for (const {name, space} of this._storages) {
            const row = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, margin_top: 6, margin_bottom: 6});
            row.append(new Gtk.Label({label: name, xalign: 0}));
            if (space) {
                row.append(new Gtk.Label({
                    label: `${GLib.format_size(space.free)} free of ${GLib.format_size(space.total)}`,
                    xalign: 0, css_classes: ['caption', 'dim-label'],
                }));
            }
            this._storageList.append(row);
        }
    }

    _goBack() {
        const last = this._history.pop();
        if (last)
            this._go(last.path, last);
    }

    _goUp() {
        if (this._path !== this._storage.path)
            this._go(this._path.slice(0, this._path.lastIndexOf('/')));
    }

    /** Opens a folder. `last` is how it looked before, when going back to it. */
    async _go(path, last = null) {
        const phone = this._phone;
        if (path !== this._path) {
            if (this._path && !last)
                this._history.push({path: this._path, files: this._files, query: this._query, found: this._found});
            this._from = this._path;
            this._path = path;
            this._storage = this._storages.find(storage => `${path}/`.startsWith(`${storage.path}/`)) ?? INTERNAL;
            this._search.text = this._query = '';
            this._found = null;
            this._files = last?.files ?? [];
            this._note.visible = false;
            this._showPath();
            if (last?.found) {
                this._query = last.query;
                this._showFound(last.found);
            } else {
                this._list(this._files, 'Reading folder…');
            }
            if (last?.query)
                this._search.text = last.query; // Searches again if it wasn't finished
        } else if (!this._files.length && !this._query) {
            this._show('Reading folder…');
        }
        try {
            const files = (await Adb.listFiles(phone.serial, path))
                .map(file => ({...file, path: `${path}/${file.name}`}));
            if (path !== this._path || phone !== this._phone)
                return;
            // Leaves a list that is still right where it was scrolled to.
            const same = files.length && JSON.stringify(files) === JSON.stringify(this._files);
            this._files = files;
            if (!this._query && !same)
                this._list(files, EMPTY);
        } catch (error) {
            logError(error);
            if (path === this._path && phone === this._phone && !this._query)
                this._show('Couldn’t open this folder');
        }
    }

    _showPath() {
        const {name, path: root} = this._storage;
        const folders = [[name, root]];
        for (const folder of this._path.slice(root.length + 1).split('/').filter(Boolean))
            folders.push([folder, `${folders.at(-1)[1]}/${folder}`]);
        for (let child; (child = this._crumbs.get_first_child());)
            this._crumbs.remove(child);
        for (const [folder, path] of folders) {
            if (path !== root)
                this._crumbs.append(new Gtk.Label({label: '›', css_classes: ['dim-label']}));
            const button = new Gtk.Button({
                child: new Gtk.Label({label: folder, ellipsize: Pango.EllipsizeMode.MIDDLE, max_width_chars: 24}),
                tooltip_text: folder, css_classes: path === this._path ? ['flat', 'crumb'] : ['flat', 'crumb', 'dim-label'],
            });
            button.connect('clicked', () => this._go(path));
            this._crumbs.append(button);
        }
        this._search.placeholder_text = `Search in ${folders.at(-1)[0]}`;
        this._hint.visible = this._path === root;
        this._back.sensitive = this._history.length > 0;
    }

    _list(files, otherwise) {
        this._model.splice(0, this._model.n_items, files.map(file => new FileItem(file)));
        if (!files.length) {
            this._show(otherwise);
            return;
        }
        this._stack.visible_child_name = 'files';
        // After Back or Up, shows the folder you were in.
        const from = files.findIndex(({path, folder}) => folder && `${this._from}/`.startsWith(`${path}/`));
        if (from >= 0)
            this._view.scroll_to(from, Gtk.ListScrollFlags.FOCUS, null);
        this._from = null;
    }

    _showFound(found) {
        this._found = found;
        this._list(found.slice(0, FOUND), 'Nothing found');
        this._note.label = `Showing ${FOUND} results. Type more to find the right one.`;
        this._note.visible = found.length > FOUND;
    }

    /** Filters the open folder at once, then adds what the phone finds in the folders inside it. */
    async _find() {
        const query = this._search.text.trim();
        if (query === this._query)
            return;
        this._query = query;
        this._found = null;
        this._note.visible = false;
        if (!query) {
            this._list(this._files, EMPTY);
            return;
        }
        const {_phone: phone, _path: path} = this;
        const current = () => query === this._query && path === this._path && phone === this._phone;
        const here = this._files.filter(({name}) => name.toLowerCase().includes(query.toLowerCase()));
        this._list(here, 'Searching…');
        this._note.label = 'Searching the folders inside…';
        this._note.visible = here.length > 0;
        try {
            const found = await Adb.findFiles(phone.serial, path, query, FOUND + 1);
            if (!current())
                return;
            this._showFound(found);
        } catch (error) {
            logError(error);
            if (!current())
                return;
            this._note.label = 'Couldn’t search the folders inside';
            if (!here.length)
                this._show('Couldn’t search');
        }
    }

    _show(text) {
        this._message.label = text;
        this._stack.visible_child_name = 'message';
    }

    async _save(remote) {
        try {
            const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ??
                GLib.get_home_dir();
            this._toast(`Saving ${GLib.path_get_basename(remote)}…`);
            const path = await Adb.download(this._phone.serial, remote, dir);
            this._toast(`Saved ${GLib.path_get_basename(path)} in Downloads`, path);
        } catch (error) {
            logError(error);
            this._toast('Couldn’t save the file');
        }
    }

    /** Sends files or folders from this computer into the open folder. */
    async send(paths) {
        const [phone, folder] = [this._phone, this._path];
        try {
            for (const path of paths) {
                this._toast(`Sending ${GLib.path_get_basename(path)}…`);
                await Adb.sendFile(phone.serial, path, `${folder}/`);
            }
            this._toast('Sent');
        } catch (error) {
            logError(error);
            this._toast('Couldn’t send the file');
        }
        if (folder === this._path && phone === this._phone)
            await this._go(folder);
    }
}
