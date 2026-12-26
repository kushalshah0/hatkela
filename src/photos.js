import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {CACHE_DIR} from './config.js';
import {moreButton, withMore} from './more.js';

const PAGE = 24;
const KEPT = 240; // Previews that stay on this computer

const PhotoItem = GObject.registerClass(class PhotoItem extends GObject.Object {
    constructor(photo, preview) {
        super();
        this.photo = photo;
        this.preview = preview;
    }
});

/** The phone's photos, newest first. Clicking one saves it and opens it. */
export class PhotosTab {
    constructor(toast) {
        this._toast = toast;
        this._shown = PAGE;
        this._all = [];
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
        this._more = moreButton(() => this._showMore());
        this.widget.add_named(withMore(grid, this._more), 'photos');
    }

    async load(phone) {
        if (phone.id !== this._phone?.id) {
            this._model.remove_all();
            this._shown = PAGE;
            this._all = [];
            this._more.visible = false;
        }
        this._phone = phone;
        if (!this._model.n_items)
            this._showLast();
        try {
            const photos = await Adb.listPhotos(phone.serial);
            if (phone !== this._phone)
                return;
            this._all = photos;
            await this._fill();
            Adb.keepPreviews(photos.slice(0, Math.max(KEPT, this._shown)), this._dir);
            GLib.file_set_contents(this._lastPath, JSON.stringify(photos.slice(0, PAGE)));
        } catch (error) {
            logError(error);
            if (phone === this._phone && !this._model.n_items)
                this._show('Couldn’t read the photos. Open this tab again to retry.');
        }
    }

    get _dir() {
        return `${CACHE_DIR}/previews-${this._phone.id.replace(/[^\w.-]/g, '_')}`;
    }

    get _lastPath() {
        return `${this._dir}.json`;
    }

    /** The photos from last time, while the phone is being asked. */
    _showLast() {
        this._show('Reading photos from your phone…');
        try {
            const photos = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(this._lastPath)[1]));
            this._setItems(photos.map(photo => new PhotoItem(photo, `${this._dir}/${photo.id}.jpg`))
                .filter(({preview}) => GLib.file_test(preview, GLib.FileTest.EXISTS)));
        } catch {
            // The first time with this phone.
        }
    }

    /** Shows the first photos, as many as asked for so far. */
    async _fill() {
        const {_phone: phone, _shown: shown} = this;
        const photos = this._all.slice(0, shown);
        const previews = await Adb.getPreviews(phone.serial, photos, this._dir);
        if (phone !== this._phone || shown !== this._shown)
            return;
        this._setItems(photos.filter(photo => previews.has(photo.id))
            .map(photo => new PhotoItem(photo, previews.get(photo.id))));
        this._more.visible = shown < this._all.length;
        this._more.label = `Show more (${(this._all.length - shown).toLocaleString()})`;
        if (!this._model.n_items)
            this._show('No photos found');
    }

    /** Leaves the photos that stay in place, so the grid doesn't jump. */
    _setItems(items) {
        let same = 0;
        while (same < items.length && this._model.get_item(same)?.photo.id === items[same].photo.id)
            same++;
        this._model.splice(same, this._model.n_items - same, items.slice(same));
        if (items.length)
            this.widget.visible_child_name = 'photos';
    }

    async _showMore() {
        this._shown += PAGE;
        this._more.label = 'Reading photos…';
        try {
            await this._fill();
        } catch (error) {
            logError(error);
            this._shown -= PAGE;
            this._more.label = 'Show more';
            this._toast('Couldn’t read more photos');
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
