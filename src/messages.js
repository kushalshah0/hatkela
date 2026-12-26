import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import * as Adb from './adb.js';
import {conversations} from './parse.js';

const SHOWN = 100; // Messages of one conversation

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

/** Text messages. Replies are written on the phone, in its own messages app. */
export class MessagesTab {
    constructor(onReply) {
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
        // Its height is only known after layout, so go to the newest message then.
        scroller.vadjustment.connect('changed', adjustment => {
            if (this._toEnd)
                adjustment.value = adjustment.upper;
        });
        scroller.vadjustment.connect('value-changed', ({value, upper, page_size: page}) =>
            (this._toEnd = value + page >= upper - 1));
        const chat = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        chat.append(bar);
        chat.append(scroller);

        this._message = new Gtk.Label({css_classes: ['dim-label'], wrap: true});
        this.widget = new Gtk.Stack({vexpand: true});
        this.widget.add_named(this._message, 'message');
        this.widget.add_named(new Gtk.ScrolledWindow({
            child: this._list, hscrollbar_policy: Gtk.PolicyType.NEVER,
        }), 'list');
        this.widget.add_named(chat, 'chat');
        this._chats = [];
    }

    async load(phone) {
        if (phone.id !== this._phone?.id) {
            this._chats = [];
            this._chat = this._contacts = null;
            this._show('Reading messages…');
        }
        this._phone = phone;
        try {
            const [messages, contacts] = await Promise.all([
                Adb.getMessages(phone.serial),
                this._contacts ?? Adb.getContacts(phone.serial),
            ]);
            if (phone !== this._phone)
                return;
            this._contacts = contacts;
            const chats = conversations(messages, contacts);
            if (!chats.length)
                this._show('No text messages');
            // Rebuilding the same list would lose the scroll position.
            else if (JSON.stringify(chats) !== JSON.stringify(this._chats))
                this._update(chats);
        } catch (error) {
            logError(error);
            if (phone === this._phone && !this._chats.length)
                this._show('Couldn’t read the messages');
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
        for (const chat of chats)
            this._list.append(this._row(chat));
        const open = chats.find(({id}) => id === this._chat?.id);
        if (!open || JSON.stringify(open) !== before)
            this.open(open?.id ?? null);
    }

    _row({name, unread, messages: [{time, text}]}) {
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
        row.append(new Gtk.Label({
            label: text.replace(/\s+/g, ' '), xalign: 0, ellipsize: Pango.EllipsizeMode.END,
            css_classes: unread ? [] : ['dim-label'],
        }));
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
        if (!same)
            this._toEnd = true;
        clear(this._bubbles);
        for (const {text, time, sent} of this._chat.messages.slice(0, SHOWN).reverse()) {
            const align = sent ? Gtk.Align.END : Gtk.Align.START;
            this._bubbles.append(new Gtk.Label({
                label: text, wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, xalign: 0,
                selectable: true, max_width_chars: 48, halign: align,
                css_classes: sent ? ['bubble', 'sent'] : ['bubble'],
            }));
            this._bubbles.append(new Gtk.Label({
                label: timeText(time), halign: align, css_classes: ['caption', 'dim-label'],
            }));
        }
    }
}
