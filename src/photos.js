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

const picturesDir = () =>
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.get_home_dir();

/** The phone's photos, newest first. Clicking one saves it and opens it. */
export class PhotosTab {
    constructor(toast) {
        this._toast = toast;
        this._shown = PAGE;
        this._all = [];
        this._model = new Gio.ListStore({item_type: PhotoItem.$gtype});

        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => {
            const tile = new Gtk.Overlay({child: new Gtk.Picture({
                content_fit: Gtk.ContentFit.COVER, width_request: 110, height_request: 110,
            })});
            tile.add_overlay(new Gtk.Image({
                icon_name: 'object-select-symbolic', css_classes: ['photo-check'],
                halign: Gtk.Align.END, valign: Gtk.Align.START,
            }));
            item.child = tile;
        });
        factory.connect('bind', (_factory, {child, item}) => {
            child.child.set_filename(item.preview);
            child.tooltip_text = GLib.path_get_basename(item.photo.path);
            item.tile = child;
            this._showChosen(item);
        });
        factory.connect('unbind', (_factory, {child, item}) => {
            child.child.set_filename(null);
            item.tile = null;
        });

        const grid = new Gtk.GridView({
            model: new Gtk.NoSelection({model: this._model}), factory,
            single_click_activate: true, min_columns: 2, max_columns: 8,
        });
        grid.connect('activate', (_grid, position) => {
            const item = this._model.get_item(position);
            if (this._select.active)
                this._choose(item);
            else
                this._save(item.photo);
        });

        this._chosen = new Set();
        this._select = new Gtk.ToggleButton({label: 'Select', css_classes: ['flat']});
        this._select.connect('toggled', () => this._clearChosen());
        this._saveChosen = new Gtk.Button({visible: false, css_classes: ['suggested-action']});
        this._saveChosen.connect('clicked', () => this._saveAll());
        this._hint = new Gtk.Label({
            xalign: 0, hexpand: true, css_classes: ['caption', 'dim-label'],
            ellipsize: Pango.EllipsizeMode.END,
        });
        const bar = new Gtk.Box({
            spacing: 6, margin_start: 12, margin_end: 12, margin_top: 2, margin_bottom: 6,
        });
        for (const child of [this._hint, this._saveChosen, this._select])
            bar.append(child);

        this._message = new Gtk.Label({
            css_classes: ['dim-label'], wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        this.widget = new Gtk.Stack({vexpand: true});
        this.widget.add_named(this._message, 'message');
        this._more = moreButton(() => this._showMore());
        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        page.append(bar);
        page.append(withMore(grid, this._more));
        this.widget.add_named(page, 'photos');
        this._clearChosen();
    }

    async load(phone) {
        if (phone.id !== this._phone?.id) {
            this._model.remove_all();
            this._select.active = false;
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

    _choose(item) {
        if (this._saving)
            return;
        if (!this._chosen.delete(item))
            this._chosen.add(item);
        this._showChosen(item);
        this._updateBar();
    }

    _showChosen(item) {
        if (!item.tile)
            return;
        const chosen = this._chosen.has(item);
        item.tile.get_last_child().visible = chosen;
        item.tile.child.opacity = chosen ? 0.6 : 1;
    }

    _clearChosen() {
        const items = [...this._chosen];
        this._chosen.clear();
        items.forEach(item => this._showChosen(item));
        this._updateBar();
    }

    _updateBar() {
        const count = this._chosen.size;
        this._select.label = this._select.active ? 'Cancel' : 'Select';
        this._hint.label = this._select.active ? 'Click the photos you want' : 'Click a photo to save it';
        this._saveChosen.visible = count > 0;
        this._saveChosen.label = `Save ${count}`;
    }

    async _saveAll() {
        const photos = [...this._chosen].map(item => item.photo);
        const {serial} = this._phone;
        this._saving = true;
        this._select.sensitive = this._saveChosen.sensitive = false;
        let saved = 0;
        try {
            for (const {path} of photos) {
                this._saveChosen.label = `Saving ${saved + 1} of ${photos.length}…`;
                await Adb.download(serial, path, picturesDir());
                saved++;
            }
            this._toast(`Saved ${saved} ${saved === 1 ? 'photo' : 'photos'} in Pictures`, picturesDir());
        } catch (error) {
            logError(error);
            this._toast(`Saved ${saved} of ${photos.length} photos. The phone stopped answering.`);
        } finally {
            this._saving = false;
            this._select.sensitive = this._saveChosen.sensitive = true;
            this._select.active = false;
        }
    }

    async _save(photo) {
        try {
            const path = await Adb.download(this._phone.serial, photo.path, picturesDir());
            this._toast(`Saved ${GLib.path_get_basename(path)} in Pictures`, path);
        } catch (error) {
            logError(error);
            this._toast('Couldn’t save the photo');
        }
    }
}
