import Adw from 'gi://Adw?version=1';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {CACHE_DIR} from './config.js';

// GNOME's thumbnails: the first page of a PDF, for example. Not everyone has it.
const Desktop = await import('gi://GnomeDesktop?version=4.0').then(module => module.default, () => null);
if (Desktop)
    Gio._promisify(Desktop.DesktopThumbnailFactory.prototype, 'generate_thumbnail_async');
Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

const DIR = `${CACHE_DIR}/files`;
const BIG = 50e6; // Larger files are only copied when asked
const TEXT = 100e3; // How much of a text is shown

const remove = path => {
    try {
        Gio.File.new_for_path(path).delete(null);
    } catch {
        // Already gone.
    }
};

/** Copies from last time. A file opened in another app has to stay until then. */
export function clearCopies() {
    try {
        const files = Gio.File.new_for_path(DIR).enumerate_children('standard::name', 0, null);
        for (const info of files)
            remove(`${DIR}/${info.get_name()}`);
    } catch {
        // Nothing was opened yet.
    }
}

/** Shows a file from the phone, with buttons to open it here or save it. */
export function showPreview(parent, serial, file, onSave) {
    const type = Gio.content_type_guess(file.name, null)[0];
    const body = new Adw.Bin({vexpand: true, hexpand: true});
    const showText = (text, child = null) => {
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 24});
        box.append(new Gtk.Label({label: text, wrap: true, natural_wrap_mode: Gtk.NaturalWrapMode.NONE}));
        if (child)
            box.append(child);
        body.child = new Adw.StatusPage({
            icon_name: Gio.content_type_get_generic_icon_name(type) ?? 'text-x-generic', child: box,
        });
    };

    let copying = null;
    let keep = false; // Another app has it open
    let closed = false;
    let stream = null;
    const copy = () => (copying ??= (async () => {
        GLib.mkdir_with_parents(DIR, 0o700);
        return Adb.download(serial, file.path, DIR);
    })().catch(error => {
        copying = null;
        throw error;
    }));

    const show = async () => {
        body.child = new Gtk.Spinner({
            spinning: true, width_request: 32, height_request: 32,
            halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER,
        });
        try {
            const path = await copy();
            const content = closed ? null : await view(path);
            if (closed)
                return;
            if (content instanceof Gtk.MediaFile) {
                stream = content;
                stream.connect('notify::error', () => stream && showText('No preview for this file'));
                if (type.startsWith('audio/'))
                    showText(file.name, new Gtk.MediaControls({media_stream: stream}));
                else
                    body.child = new Gtk.Video({media_stream: stream});
            } else if (content) {
                body.child = content;
            } else {
                showText('No preview for this kind of file');
            }
        } catch (error) {
            logError(error);
            showText('Couldn’t read this file from the phone');
        }
    };

    const open = new Gtk.Button({label: 'Open'});
    open.connect('clicked', async () => {
        open.sensitive = false;
        open.label = 'Opening…';
        keep = true;
        stream?.pause();
        try {
            await new Promise((resolve, reject) => copy().then(path => new Gtk.FileLauncher({
                file: Gio.File.new_for_path(path),
            }).launch(parent.get_root(), null, (launcher, result) => {
                try {
                    resolve(launcher.launch_finish(result));
                } catch (error) {
                    reject(error);
                }
            }), reject));
        } catch (error) {
            logError(error);
            if (!closed && !error.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                showText('Couldn’t open this file');
        }
        open.label = 'Open';
        open.sensitive = true;
    });
    const save = new Gtk.Button({label: 'Save', css_classes: ['suggested-action']});
    save.connect('clicked', () => {
        dialog.close();
        onSave();
    });

    const bar = new Gtk.Box({
        spacing: 6, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
    });
    bar.append(new Gtk.Label({
        label: `${GLib.format_size(file.size)} · ${Gio.content_type_get_description(type)}`,
        xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, css_classes: ['dim-label'],
    }));
    bar.append(open);
    bar.append(save);

    const page = new Adw.ToolbarView({content: body});
    page.add_top_bar(new Adw.HeaderBar());
    page.add_bottom_bar(bar);
    const dialog = new Adw.Dialog({
        title: file.name, child: page, content_width: 720, content_height: 560,
    });
    dialog.connect('closed', () => {
        closed = true;
        stream?.pause();
        stream = null;
        body.child = null;
        copying?.then(path => keep || remove(path), () => {});
    });
    dialog.present(parent);

    if (file.size <= BIG) {
        show();
    } else {
        const button = new Gtk.Button({
            label: 'Show preview', halign: Gtk.Align.CENTER, css_classes: ['pill'],
        });
        button.connect('clicked', show);
        showText('This is a big file, so it can take a while to copy.', button);
    }
    return dialog;
}

/** A widget or media that shows the file, or null. */
async function view(path) {
    const file = Gio.File.new_for_path(path);
    const start = file.read(null).read_bytes(TEXT, null).toArray();
    const [type] = Gio.content_type_guess(path, start);
    if (/^(video|audio)\//.test(type))
        return Gtk.MediaFile.new_for_file(file);

    const picture = paintable => new Gtk.Picture({paintable, content_fit: Gtk.ContentFit.SCALE_DOWN});
    if (type.startsWith('image/')) {
        try {
            const [, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
            const image = await GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(file.read(null),
                Math.min(width || 1600, 1600), Math.min(height || 1600, 1600), true, null);
            return picture(Gdk.Texture.new_for_pixbuf(image.apply_embedded_orientation()));
        } catch (error) {
            logError(error);
            return null;
        }
    }
    if (Gio.content_type_is_a(type, 'text/plain')) {
        const text = new Gtk.TextView({
            editable: false, cursor_visible: false, monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
            left_margin: 12, right_margin: 12, top_margin: 12, bottom_margin: 12,
        });
        text.buffer.text = new TextDecoder().decode(start).replaceAll('\0', '') +
            (start.length === TEXT ? '\n…' : '');
        return new Gtk.ScrolledWindow({child: text});
    }
    try {
        const factory = Desktop?.DesktopThumbnailFactory.new(Desktop.DesktopThumbnailSize.XXLARGE);
        if (factory?.can_thumbnail(file.get_uri(), type, 0))
            return picture(Gdk.Texture.new_for_pixbuf(
                await factory.generate_thumbnail_async(file.get_uri(), type, null)));
    } catch (error) {
        logError(error);
    }
    return null;
}
