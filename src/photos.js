import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {CACHE_DIR} from './config.js';

const PhotoItem = GObject.registerClass(class PhotoItem extends GObject.Object {
    constructor(photo, preview) {
        super();
        this.photo = photo;
        this.preview = preview;
    }
});

/** The phone's newest photos. Clicking one saves it and opens it. */
export class PhotosTab {
    constructor(toast) {
        this._toast = toast;
        this._model = new Gio.ListStore({item_type: PhotoItem.$gtype});

        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => (item.child = new Gtk.Picture({
            content_fit: Gtk.ContentFit.COVER, width_request: 110, height_request: 110,
        })));
        factory.connect('bind', (_factory, {child, item}) => {
            child.set_filename(item.preview);
            child.tooltip_text = GLib.path_get_basename(item.photo.path);
        });
        factory.connect('unbind', (_factory, {child}) => child.set_filename(null));

        const grid = new Gtk.GridView({
            model: new Gtk.NoSelection({model: this._model}), factory,
            single_click_activate: true, min_columns: 2, max_columns: 8,
        });
        grid.connect('activate', (_grid, position) =>
            this._save(this._model.get_item(position).photo));

        this._message = new Gtk.Label({
            css_classes: ['dim-label'], wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        this.widget = new Gtk.Stack({vexpand: true});
        this.widget.add_named(this._message, 'message');
        this.widget.add_named(new Gtk.ScrolledWindow({
            child: grid, hscrollbar_policy: Gtk.PolicyType.NEVER,
        }), 'photos');
    }

    async load(phone) {
        if (phone.id !== this._phone?.id)
            this._model.remove_all();
        this._phone = phone;
        if (!this._model.n_items)
            this._show('Reading photos from your phone…');
        try {
            const photos = await Adb.listPhotos(phone.serial);
            const dir = `${CACHE_DIR}/previews-${phone.id.replace(/[^\w.-]/g, '_')}`;
            const previews = await Adb.getPreviews(phone.serial, photos, dir);
            if (phone !== this._phone)
                return;
            const items = photos.filter(photo => previews.has(photo.id))
                .map(photo => new PhotoItem(photo, previews.get(photo.id)));
            this._model.splice(0, this._model.n_items, items);
            if (items.length)
                this.widget.visible_child_name = 'photos';
            else
                this._show('No photos found');
        } catch (error) {
            logError(error);
            if (phone === this._phone && !this._model.n_items)
                this._show('Couldn’t read the photos. Open this tab again to retry.');
        }
    }

    _show(text) {
        this._message.label = text;
        this.widget.visible_child_name = 'message';
    }

    async _save(photo) {
        try {
            const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ??
                GLib.get_home_dir();
            const path = await Adb.download(this._phone.serial, photo.path, dir);
            this._toast(`Saved ${GLib.path_get_basename(path)} in Pictures`, path);
        } catch (error) {
            logError(error);
            this._toast('Couldn’t save the photo');
        }
    }
}
