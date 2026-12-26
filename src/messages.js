import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {moreButton} from './more.js';
import {codeIn, conversations} from './parse.js';

const READ = 500; // Reading fewer takes the phone just as long
const CHATS = 20;
const BUBBLES = 30;
const CODE_HOURS = 24; // Older codes in the list are of no use

function timeText(ms) {
    const time = GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000));
    const now = GLib.DateTime.new_now_local();
    if (time.format('%F') === now.format('%F'))
        return time.format('%H:%M');
    return time.format(time.get_year() === now.get_year() ? '%-d %b' : '%-d %b %Y');
}

function clear(box) {
    for (let child; (child = box.get_first_child());)
        box.remove(child);
}

/** Removes the rows from this position on. */
function clearFrom(list, position) {
    for (let row; (row = list.get_row_at_index(position));)
        list.remove(row);
}

/** Text messages. Replies are written on the phone, in its own messages app. */
export class MessagesTab {
    constructor(onReply, toast) {
        this._toast = toast;
        this._list = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE, css_classes: ['navigation-sidebar'],
        });
        this._list.connect('row-activated', (_list, row) => this.open(this._chats[row.get_index()].id));

        const back = new Gtk.Button({
            icon_name: 'go-previous-symbolic', tooltip_text: 'All messages', css_classes: ['flat'],
        });
        back.connect('clicked', () => this.open(null));
        this._title = new Gtk.Label({
            xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, css_classes: ['heading'],
        });
        this._reply = new Gtk.Button({label: 'Reply on phone', css_classes: ['suggested-action']});
        this._reply.connect('clicked', () => onReply(this._chat.address));
        const bar = new Gtk.Box({
            spacing: 6, margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6,
        });
        for (const child of [back, this._title, this._reply])
            bar.append(child);

        this._bubbles = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, valign: Gtk.Align.END,
            margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 12,
        });
        const scroller = new Gtk.ScrolledWindow({
            child: this._bubbles, hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true,
        });
        this._scroll = scroller.vadjustment;
        this._earlier = moreButton(() => this._showEarlier(), 'Show earlier messages');
        this._scroll.connect('value-changed', ({value, upper, page_size: page}) => {
            if (!this._settling)
                this._fromEnd = value + page >= upper - 1 ? 0 : upper - value;
        });
        const chat = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        chat.append(bar);
        chat.append(scroller);

        this._more = moreButton(() => this._showMore());
        const list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        list.append(this._list);
        list.append(this._more);

        this._message = new Gtk.Label({css_classes: ['dim-label'], wrap: true});
        this.widget = new Gtk.Stack({vexpand: true});
        this.widget.add_named(this._message, 'message');
        this.widget.add_named(new Gtk.ScrolledWindow({
            child: list, hscrollbar_policy: Gtk.PolicyType.NEVER,
        }), 'list');
        this.widget.add_named(chat, 'chat');
        this._reset();
    }

    _reset() {
        this._chats = [];
        this._chat = this._contacts = null;
        this._read = READ;
        this._listed = CHATS;
        this._hasOlder = false;
    }

    /** Returns whether it worked. */
    async load(phone) {
        if (phone.id !== this._phone?.id) {
            this._reset();
            this._show('Reading messages…');
        }
        this._phone = phone;
        const read = this._read;
        try {
            const [messages, contacts] = await Promise.all([
                Adb.getMessages(phone.serial, read),
                this._contacts ?? Adb.getContacts(phone.serial),
            ]);
            if (phone !== this._phone || read !== this._read)
                return false;
            this._contacts = contacts;
            this._hasOlder = messages.length >= read;
            const chats = conversations(messages, contacts);
            if (!chats.length)
                this._show('No text messages');
            // Rebuilding the same list would lose the scroll position.
            else if (JSON.stringify(chats) !== JSON.stringify(this._chats))
                this._update(chats);
            this._updateMore();
            return true;
        } catch (error) {
            logError(error);
            if (phone === this._phone && !this._chats.length)
                this._show('Couldn’t read the messages');
            return false;
        }
    }

    _show(text) {
        this._message.label = text;
        this.widget.visible_child_name = 'message';
    }

    _update(chats) {
        const before = JSON.stringify(this._chat);
        this._chats = chats;
        clear(this._list);
        for (const chat of chats.slice(0, this._listed))
            this._list.append(this._row(chat));
        const open = chats.find(({id}) => id === this._chat?.id);
        if (!open || JSON.stringify(open) !== before)
            this.open(open?.id ?? null);
    }

    _updateMore() {
        this._more.visible = this._listed < this._chats.length || this._hasOlder;
    }

    async _showMore() {
        const before = this._chats.length;
        if (this._listed >= before)
            await this._readOlder(() => this._chats.length > before);
        const shown = Math.min(this._listed, before);
        this._listed += CHATS;
        clearFrom(this._list, shown);
        for (const chat of this._chats.slice(shown, this._listed))
            this._list.append(this._row(chat));
        this._updateMore();
    }

    async _showEarlier() {
        const {id, messages: {length}} = this._chat;
        const current = () => this._chat?.id === id;
        if (this._bubblesShown >= length)
            await this._readOlder(() => !current() || this._chat.messages.length > length);
        if (!current())
            return;
        this._bubblesShown += BUBBLES;
        this._fromEnd = this._scroll.upper - this._scroll.value; // Stay at the same message
        this._draw();
    }

    /** Reads further back until there is something new to show, or no more. */
    async _readOlder(found) {
        const phone = this._phone;
        while (this._hasOlder && !found() && phone === this._phone) {
            this._read *= 2;
            if (!await this.load(phone))
                return;
        }
    }

    _codeButton(code) {
        const button = new Gtk.Button({
            label: `Copy ${code}`, css_classes: ['caption', 'copy-code'],
            valign: Gtk.Align.CENTER, tooltip_text: 'Copy this code',
        });
        button.connect('clicked', () => {
            button.get_clipboard().set(code);
            this._toast(`Copied ${code}`);
        });
        return button;
    }

    _row({name, unread, messages: [{time, text, sent}]}) {
        const top = new Gtk.Box({spacing: 12});
        top.append(new Gtk.Label({
            label: name, xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END,
            css_classes: unread ? ['heading'] : [],
        }));
        top.append(new Gtk.Label({
            label: timeText(time), css_classes: ['caption', unread ? 'accent' : 'dim-label'],
        }));
        const row = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 2, margin_top: 6, margin_bottom: 6,
        });
        row.append(top);
        const bottom = new Gtk.Box({spacing: 12});
        bottom.append(new Gtk.Label({
            label: text.replace(/\s+/g, ' '), xalign: 0, hexpand: true,
            ellipsize: Pango.EllipsizeMode.END, css_classes: unread ? [] : ['dim-label'],
        }));
        const code = !sent && Date.now() - time < CODE_HOURS * 3600e3 && codeIn(text);
        if (code)
            bottom.append(this._codeButton(code));
        row.append(bottom);
        return row;
    }

    /** Shows one conversation, or the list of them. */
    open(id) {
        const same = id === this._chat?.id;
        this._chat = this._chats.find(chat => chat.id === id) ?? null;
        this.widget.visible_child_name = this._chat ? 'chat' : 'list';
        if (!this._chat)
            return;
        this._title.label = this._chat.name;
        this._reply.visible = this._chat.canReply;
        if (!same) {
            this._fromEnd = 0;
            this._bubblesShown = BUBBLES;
        }
        this._draw();
    }

    /**
     * Scrolls to `_fromEnd`, where 0 is the newest message. The height is only
     * known after the next frame, and GTK ignores scrolling during layout.
     */
    _settle() {
        if (this._settling)
            this._bubbles.remove_tick_callback(this._settling);
        let laidOut = false;
        this._settling = this._bubbles.add_tick_callback(() => {
            if (!laidOut) {
                laidOut = true;
                return GLib.SOURCE_CONTINUE;
            }
            this._scroll.value = this._scroll.upper - this._fromEnd;
            this._settling = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _draw() {
        this._settle();
        clear(this._bubbles);
        const {messages} = this._chat;
        this._earlier.visible = this._bubblesShown < messages.length || this._hasOlder;
        this._bubbles.append(this._earlier);
        for (const {text, time, sent} of messages.slice(0, this._bubblesShown).reverse()) {
            const align = sent ? Gtk.Align.END : Gtk.Align.START;
            this._bubbles.append(new Gtk.Label({
                label: text, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, xalign: 0,
                selectable: true, max_width_chars: 48, halign: align,
                css_classes: sent ? ['bubble', 'sent'] : ['bubble'],
            }));
            const line = new Gtk.Box({spacing: 8, halign: align});
            line.append(new Gtk.Label({
                label: timeText(time), css_classes: ['caption', 'dim-label'],
            }));
            const code = !sent && codeIn(text);
            if (code)
                line.append(this._codeButton(code));
            this._bubbles.append(line);
        }
    }
}
