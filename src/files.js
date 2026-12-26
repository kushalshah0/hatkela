import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';

const ROOT = '/sdcard';

const FileItem = GObject.registerClass(class FileItem extends GObject.Object {
    constructor(file) {
        super();
        this.file = file;
    }
});

/** Browses the phone's storage. Clicking a file saves it to Downloads. */
export class FilesTab {
    constructor(toast) {
        this._toast = toast;
        this._path = ROOT;
        this._model = new Gio.ListStore({item_type: FileItem.$gtype});

        this._up = new Gtk.Button({
            icon_name: 'go-up-symbolic', tooltip_text: 'Up one folder', css_classes: ['flat'],
        });
        this._up.connect('clicked', () =>
            this._go(this._path.slice(0, this._path.lastIndexOf('/'))));
        this._title = new Gtk.Label({
            xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.START,
            css_classes: ['heading'],
        });
        const bar = new Gtk.Box({
            spacing: 6, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
        });
        bar.append(this._up);
        bar.append(this._title);
        bar.append(new Gtk.Label({label: 'Drop files here to send', css_classes: ['caption', 'dim-label']}));

        this._message = new Gtk.Label({css_classes: ['dim-label'], wrap: true});
        this._stack = new Gtk.Stack({vexpand: true});
        this._stack.add_named(this._message, 'message');
        this._stack.add_named(new Gtk.ScrolledWindow({
            child: this._buildList(), hscrollbar_policy: Gtk.PolicyType.NEVER,
        }), 'files');

        this.widget = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        this.widget.append(bar);
        this.widget.append(this._stack);

        const drop = Gtk.DropTarget.new(Gdk.FileList.$gtype, Gdk.DragAction.COPY);
        drop.connect('drop', (_drop, list) => {
            this.send(list.get_files().map(file => file.get_path()).filter(Boolean));
            return true;
        });
        this.widget.add_controller(drop);
    }

    _buildList() {
        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => {
            const row = new Gtk.Box({
                spacing: 12, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
            });
            row.append(new Gtk.Image());
            row.append(new Gtk.Label({
                xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.MIDDLE,
            }));
            row.append(new Gtk.Label({css_classes: ['caption', 'dim-label', 'numeric']}));
            item.child = row;
        });
        factory.connect('bind', (_factory, {child, item: {file}}) => {
            const icon = child.get_first_child();
            icon.icon_name = file.folder ? 'folder-symbolic' : 'text-x-generic-symbolic';
            icon.get_next_sibling().label = file.name;
            child.get_last_child().label = file.folder ? '' : GLib.format_size(file.size);
        });
        const list = new Gtk.ListView({
            model: new Gtk.NoSelection({model: this._model}), factory,
            single_click_activate: true, css_classes: ['navigation-sidebar'],
        });
        list.connect('activate', (_list, position) => {
            const {name, folder} = this._model.get_item(position).file;
            if (folder)
                this._go(`${this._path}/${name}`);
            else
                this._save(`${this._path}/${name}`);
        });
        return list;
    }

    async load(phone) {
        const changed = phone.id !== this._phone?.id;
        this._phone = phone;
        await this._go(changed ? ROOT : this._path);
    }

    async _go(path) {
        const phone = this._phone;
        if (path !== this._path || !this._model.n_items) {
            this._model.remove_all();
            this._show('Reading folder…');
        }
        this._path = path;
        this._title.label = path === ROOT ? 'Phone storage' : path.slice(ROOT.length + 1);
        this._up.sensitive = path !== ROOT;
        try {
            const files = await Adb.listFiles(phone.serial, path);
            if (path !== this._path || phone !== this._phone)
                return;
            this._model.splice(0, this._model.n_items, files.map(file => new FileItem(file)));
            if (files.length)
                this._stack.visible_child_name = 'files';
            else
                this._show('This folder is empty');
        } catch (error) {
            logError(error);
            if (path === this._path && phone === this._phone)
                this._show('Couldn’t open this folder');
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
