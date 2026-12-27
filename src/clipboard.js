import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';

const LIMIT = 200_000;
const SETTLE_MS = 250; // Some apps set the clipboard several times in a row

Gio._promisify(Gdk.Clipboard.prototype, 'read_text_async');

/**
 * Puts what is copied here on the phone's clipboard, and back if the phone
 * allows. Text only, and no passwords.
 */
export class ClipboardSync {
    constructor(clipboard) {
        this._clipboard = clipboard;
        clipboard.connect('changed', () => this._changed());
    }

    /** Shares with this phone, or with none. */
    watch(phone) {
        if (phone?.serial === this._serial)
            return;
        this._serial = phone?.serial;
        this._phone?.stop();
        this._phone = phone ? phone.direct.shareClipboard(text => this.copy(text)) : null;
    }

    /** Text that comes from the phone. */
    copy(text) {
        this._last = text;
        this._clipboard.set(text);
    }

    _changed() {
        if (!this._phone || this._settling)
            return;
        this._settling = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settling = 0;
            this._send().catch(() => {}); // Nothing copied, or not text
            return GLib.SOURCE_REMOVE;
        });
    }

    async _send() {
        // Password managers mark what they copy with this.
        const formats = this._clipboard.get_formats().get_mime_types() ?? [];
        if (formats.includes('x-kde-passwordManagerHint'))
            return;
        const text = await this._clipboard.read_text_async(null);
        if (!text || text.length > LIMIT || text === this._last)
            return;
        this._last = text;
        this._phone?.paste(text);
    }
}
