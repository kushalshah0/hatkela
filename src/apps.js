import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {CACHE_DIR} from './config.js';
import {moreButton, withMore} from './more.js';
import {visibleApps} from './parse.js';
import {cachedApps, loadApps} from './scrcpy.js';
import {save, settings} from './settings.js';

const RECENT = 5;
const PAGE = 24;

const AppItem = GObject.registerClass(class AppItem extends GObject.Object {
    constructor(app) {
        super();
        this.app = app;
    }
});

/** The phone's apps: recent ones, then all of them with favourites first. */
export class AppsTab {
    constructor(open, toast) {
        this._open = open;
        this._toast = toast;
        this.apps = [];
        this._limit = PAGE;
        this._triedIcons = new Set();
        this.model = new Gio.ListStore({item_type: AppItem.$gtype});

        this.search = new Gtk.SearchEntry({
            placeholder_text: 'Search phone apps',
            margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
        });
        this.search.connect('search-changed', () => {
            this._limit = PAGE;
            this._show();
        });
        this.search.connect('activate', () => {
            const first = this.model.get_item(0);
            if (first)
                this._open(first.app);
        });

        this.recent = new Gtk.Box({spacing: 6, margin_start: 12, margin_end: 12});
        this._recentRow = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, visible: false, margin_bottom: 6,
        });
        this._recentRow.append(new Gtk.Label({
            label: 'Recent', xalign: 0, margin_start: 18, css_classes: ['caption-heading', 'dim-label'],
        }));
        this._recentRow.append(this.recent);
        this._recentRow.append(new Gtk.Separator({margin_start: 12, margin_end: 12}));

        this._message = new Gtk.Label({
            css_classes: ['dim-label'], wrap: true, justify: Gtk.Justification.CENTER,
            margin_start: 18, margin_end: 18,
        });
        this._stack = new Gtk.Stack({vexpand: true});
        this._stack.add_named(this._message, 'message');
        this._more = moreButton(() => this._showMore());
        this._stack.add_named(withMore(this._buildGrid(), this._more), 'apps');

        this.widget = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        for (const child of [this.search, this._recentRow, this._stack])
            this.widget.append(child);
    }

    _buildGrid() {
        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_factory, item) => {
            const star = new Gtk.Button({
                halign: Gtk.Align.END, valign: Gtk.Align.START,
                css_classes: ['flat', 'circular', 'app-star'],
            });
            star.connect('clicked', () => this.toggleFavourite(item.item.app));
            const tile = new Gtk.Overlay({child: this._buildTile(), css_classes: ['app-tile']});
            tile.add_overlay(star);
            item.child = tile;
        });
        factory.connect('bind', (_factory, {child, item: {app}}) => {
            this._fillTile(child.child, app);
            const favourite = settings.favourites.includes(app.id);
            const star = child.get_last_child();
            star.icon_name = favourite ? 'starred-symbolic' : 'non-starred-symbolic';
            star.tooltip_text = favourite ? 'Remove from favourites' : 'Add to favourites';
            if (favourite)
                child.add_css_class('favourite');
            else
                child.remove_css_class('favourite');
        });
        const grid = new Gtk.GridView({
            model: new Gtk.NoSelection({model: this.model}), factory,
            single_click_activate: true, min_columns: 3, max_columns: 8,
            css_classes: ['app-grid'],
        });
        grid.connect('activate', (_grid, position) =>
            this._open(this.model.get_item(position).app));
        return grid;
    }

    _buildTile() {
        const tile = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, width_request: 84,
            margin_top: 10, margin_bottom: 8,
        });
        tile.append(new Gtk.Image({pixel_size: 48}));
        tile.append(new Gtk.Label({
            css_classes: ['caption'], ellipsize: Pango.EllipsizeMode.END, max_width_chars: 10,
        }));
        return tile;
    }

    _fillTile(tile, app) {
        const icon = this._iconPath(app.id);
        if (GLib.file_test(icon, GLib.FileTest.EXISTS))
            tile.get_first_child().set_from_file(icon);
        else
            tile.get_first_child().icon_name = 'application-x-executable-symbolic';
        tile.get_last_child().label = app.name;
        tile.tooltip_text = app.name;
    }

    get _iconDir() {
        return `${CACHE_DIR}/icons-${this._phone.id.replace(/[^\w.-]/g, '_')}`;
    }

    _iconPath(id) {
        return `${this._iconDir}/${id}.png`;
    }

    /** The file with an app's icon, or null. */
    iconOf(id) {
        const icon = this._iconDir && this._iconPath(id);
        return icon && GLib.file_test(icon, GLib.FileTest.EXISTS) ? icon : null;
    }

    nameOf(id) {
        return this.apps.find(app => app.id === id)?.name ?? null;
    }

    async load(phone) {
        const changed = phone.id !== this._phone?.id;
        this._phone = phone;
        if (changed) {
            this._triedIcons.clear();
            this._limit = PAGE;
            this.apps = cachedApps(phone.id) ?? [];
            this._setRecent([]);
            if (this.apps.length)
                this._show();
            else
                await this.refresh();
        }
        if (phone !== this._phone || !this.apps.length || !phone.isReady())
            return; // Not worth turning debugging on for
        await Promise.all([this._loadIcons(), this._loadRecent()]);
    }

    async refresh() {
        const phone = this._phone;
        this._message.label = 'Reading the app list from your phone…';
        this._stack.visible_child_name = 'message';
        try {
            const apps = await loadApps(phone);
            if (phone.id !== this._phone.id)
                return;
            this.apps = apps;
            this._show();
            await this._loadIcons();
        } catch (error) {
            if (phone.id !== this._phone.id)
                return;
            logError(error);
            if (this.apps.length) {
                this._show();
                this._toast('Couldn’t refresh the app list');
            } else {
                this._message.label = 'Couldn’t read the app list. Unlock the phone, then choose Refresh app list in the menu.';
            }
        }
    }

    /** Reads the icons we don't have yet; until then apps show a plain one. */
    async _loadIcons() {
        const phone = this._phone;
        if (this._loadingIcons)
            return;
        this._loadingIcons = true;
        try {
            // The apps on screen first, then the others.
            const all = this.apps.map(app => app.id);
            for (const ids of [this._items().map(({app}) => app.id), all]) {
                const missing = ids.filter(id => !this._triedIcons.has(id) &&
                    !GLib.file_test(this._iconPath(id), GLib.FileTest.EXISTS));
                if (!missing.length)
                    continue;
                await Adb.getIcons(phone.serial, missing, this._iconDir);
                if (phone.id !== this._phone.id)
                    return;
                // Some apps have no usable icon: don't ask again until next time.
                missing.forEach(id => this._triedIcons.add(id));
                this._redraw(missing);
                this._setRecent(this._recentIds);
            }
        } catch (error) {
            logError(error, 'Reading app icons');
        } finally {
            this._loadingIcons = false;
        }
    }

    async _loadRecent() {
        const phone = this._phone;
        try {
            const ids = await Adb.getRecentApps(phone.serial);
            if (phone === this._phone)
                this._setRecent(ids);
        } catch (error) {
            logError(error, 'Reading recent apps');
        }
    }

    _setRecent(ids) {
        this._recentIds = ids;
        for (let child; (child = this.recent.get_first_child());)
            this.recent.remove(child);
        const apps = ids.map(id => this.apps.find(app => app.id === id)).filter(Boolean);
        for (const app of apps.slice(0, RECENT)) {
            const tile = this._buildTile();
            tile.width_request = 64;
            this._fillTile(tile, app);
            const button = new Gtk.Button({child: tile, css_classes: ['flat']});
            button.connect('clicked', () => this._open(app));
            this.recent.append(button);
        }
        this._updateRecent();
    }

    _updateRecent() {
        this._recentRow.visible = Boolean(this.recent.get_first_child()) &&
            !this.search.text && !this.narrow;
    }

    setNarrow(narrow) {
        this.narrow = narrow;
        this._updateRecent();
    }

    _show() {
        if (!this.apps.length)
            return;
        const apps = visibleApps(this.apps, this.search.text, settings.favourites);
        this.model.splice(0, this.model.n_items,
            apps.slice(0, this._limit).map(app => new AppItem(app)));
        this._updateMore(apps.length);
        this._message.label = 'No apps match your search';
        this._stack.visible_child_name = apps.length ? 'apps' : 'message';
        this._updateRecent();
    }

    /** Adds to the end, so the grid doesn't jump back to the top. */
    _showMore() {
        const apps = visibleApps(this.apps, this.search.text, settings.favourites);
        this._limit += PAGE;
        const shown = this.model.n_items;
        this.model.splice(shown, 0, apps.slice(shown, this._limit).map(app => new AppItem(app)));
        this._updateMore(apps.length);
    }

    _updateMore(total) {
        const left = total - this.model.n_items;
        this._more.visible = left > 0;
        this._more.label = `Show more (${left})`;
    }

    _items() {
        return Array.from({length: this.model.n_items}, (_, i) => this.model.get_item(i));
    }

    /** Draws some apps again, now that they have an icon. */
    _redraw(ids) {
        this._items().forEach(({app}, i) => {
            if (ids.includes(app.id))
                this.model.splice(i, 1, [new AppItem(app)]);
        });
    }

    toggleFavourite({id}) {
        settings.favourites = settings.favourites.includes(id)
            ? settings.favourites.filter(favourite => favourite !== id)
            : [...settings.favourites, id];
        save();
        this._show();
    }
}
