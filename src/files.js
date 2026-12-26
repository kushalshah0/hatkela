import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {fileName} from './parse.js';
import {clearCopies, showPreview} from './preview.js';

const downloadsDir = () =>
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir();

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
            search_delay: 400, hexpand: true,
        });
        this._search.connect('search-changed', () => this._find());
        this._search.connect('stop-search', () => (this._search.text = ''));

        const newFolder = new Gtk.Button({
            icon_name: 'folder-new-symbolic', tooltip_text: 'New folder', css_classes: ['flat'],
        });
        newFolder.connect('clicked', () => this._newFolder());
        this._select = new Gtk.ToggleButton({label: 'Select', css_classes: ['flat']});
        this._select.connect('toggled', () => {
            this._select.label = this._select.active ? 'Cancel' : 'Select';
            this._chosen.clear();
            this._showChosen();
        });
        const tools = new Gtk.Box({spacing: 6, margin_start: 12, margin_end: 12, margin_bottom: 6});
        for (const child of [this._search, newFolder, this._select])
            tools.append(child);

        this._chosen = new Map(); // Path to file
        this._rows = new Map(); // Rows on screen to file
        this._count = new Gtk.Label({xalign: 0, hexpand: true});
        this._chosenBar = new Gtk.Box({
            spacing: 6, visible: false,
            margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
        });
        this._chosenBar.append(this._count);
        const button = (label, onClick, css = []) => {
            const widget = new Gtk.Button({label, css_classes: css});
            widget.connect('clicked', onClick);
            this._chosenBar.append(widget);
            return widget;
        };
        this._rename = button('Rename', () => this._renameDialog([...this._chosen.values()][0]));
        button('Delete', () => this._deleteDialog([...this._chosen.values()]), ['destructive-action']);
        button('Save', () => this._saveAll([...this._chosen.values()]), ['suggested-action']);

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
        this.widget.append(tools);
        this.widget.append(this._stack);
        this.widget.append(this._note);
        this.widget.append(this._chosenBar);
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
            row.append(new Gtk.CheckButton({can_target: false, can_focus: false}));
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
            this._rows.set(child, file);
            this._showRow(child, file);
            const icon = child.get_first_child().get_next_sibling();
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
        factory.connect('unbind', (_factory, {child}) => this._rows.delete(child));
        const list = new Gtk.ListView({
            model: new Gtk.NoSelection({model: this._model}), factory,
            single_click_activate: true, css_classes: ['navigation-sidebar'],
        });
        this._view = list;
        list.connect('activate', (_list, position) => {
            const {file} = this._model.get_item(position);
            if (this._select.active)
                this._choose(file);
            else if (file.folder)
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
            this._select.active = false;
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
            this._toast(`Saving ${GLib.path_get_basename(remote)}…`);
            const path = await Adb.download(this._phone.serial, remote, downloadsDir());
            this._toast(`Saved ${GLib.path_get_basename(path)} in Downloads`, path);
        } catch (error) {
            logError(error);
            this._toast('Couldn’t save the file');
        }
    }

    // --- Changing files ---

    _choose(file) {
        if (this._busy)
            return;
        if (!this._chosen.delete(file.path))
            this._chosen.set(file.path, file);
        this._showChosen();
    }

    _showRow(row, file) {
        const check = row.get_first_child();
        check.visible = this._select.active;
        check.active = this._chosen.has(file.path);
    }

    _showChosen() {
        for (const [row, file] of this._rows)
            this._showRow(row, file);
        this._count.label = `${this._chosen.size} selected`;
        this._rename.sensitive = this._chosen.size === 1;
        this._chosenBar.visible = this._chosen.size > 0;
    }

    async _saveAll(files) {
        const {serial} = this._phone;
        let saved = 0;
        this._setBusy(true);
        try {
            for (const {path} of files) {
                this._count.label = `Saving ${saved + 1} of ${files.length}…`;
                await Adb.download(serial, path, downloadsDir());
                saved++;
            }
            this._toast(`Saved ${saved} ${saved === 1 ? 'item' : 'items'} in Downloads`, downloadsDir());
        } catch (error) {
            logError(error);
            this._toast(`Saved ${saved} of ${files.length}. The phone didn’t send the next one.`);
        }
        this._setBusy(false);
        this._select.active = false;
    }

    _setBusy(busy) {
        this._busy = busy;
        this._chosenBar.sensitive = this._select.sensitive = !busy;
    }

    /** Asks for a name, then calls back with it. */
    _nameDialog(heading, button, name, onName) {
        const entry = new Gtk.Entry({text: name, activates_default: true});
        const dialog = new Adw.AlertDialog({
            heading, extra_child: entry, default_response: 'ok', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('ok', button);
        dialog.set_response_appearance('ok', Adw.ResponseAppearance.SUGGESTED);
        const check = () => dialog.set_response_enabled('ok',
            Boolean(fileName(entry.text)) && fileName(entry.text) !== name);
        entry.connect('changed', check);
        check();
        dialog.connect('response', (_dialog, response) => {
            if (response === 'ok')
                onName(fileName(entry.text));
        });
        dialog.present(this.widget);
        entry.grab_focus();
        // Typing replaces the name but keeps the ending, such as .pdf.
        const end = name.lastIndexOf('.');
        entry.select_region(0, end > 0 ? [...name.slice(0, end)].length : -1);
        return {dialog, entry};
    }

    _newFolder() {
        const {serial} = this._phone;
        const folder = this._path;
        return this._nameDialog('New folder', 'Create', '', name =>
            this._change(() => Adb.makeFolder(serial, `${folder}/${name}`),
                `Created ${name}`, 'Couldn’t create the folder'));
    }

    _renameDialog({path, name}) {
        const {serial} = this._phone;
        const folder = path.slice(0, path.lastIndexOf('/'));
        return this._nameDialog('Rename', 'Rename', name, newName =>
            this._change(() => Adb.renameFile(serial, path, `${folder}/${newName}`),
                `Renamed to ${newName}`, 'Couldn’t rename it'));
    }

    _deleteDialog(files) {
        const {serial} = this._phone;
        const what = files.length === 1 ? `“${files[0].name}”` : `${files.length} items`;
        const inside = files.some(({folder}) => folder) ? ' Folders are deleted with everything inside them.' : '';
        const dialog = new Adw.AlertDialog({
            heading: `Delete ${what}?`,
            body: `This deletes from your phone and can’t be undone.${inside}`,
            default_response: 'cancel', close_response: 'cancel',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('delete', 'Delete');
        dialog.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', (_dialog, response) => {
            if (response === 'delete') {
                this._change(() => Adb.deleteFiles(serial, files.map(({path}) => path)),
                    `Deleted ${what}`, 'The phone didn’t allow deleting everything');
            }
        });
        dialog.present(this.widget);
        return dialog;
    }

    async _change(action, done, failed) {
        this._setBusy(true);
        try {
            await action();
            this._toast(done);
        } catch (error) {
            logError(error);
            this._toast(error.message.includes('File exists') ? 'That name is already used here' : failed);
        }
        this._setBusy(false);
        this._select.active = false;
        // Everything found before may have changed.
        this._history.forEach(last => (last.found = null));
        await this._go(this._path);
        if (this._query) {
            this._query = '';
            await this._find();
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
