import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {save, settings} from './settings.js';

/** Where the user chooses what the phone can run on this computer. */
export function editCommands(parent, onChange) {
    const list = new Adw.PreferencesGroup({
        title: 'Commands', description: 'Buttons on your phone, under Control my computer → More.',
    });
    const name = new Adw.EntryRow({title: 'Name'});
    const command = new Adw.EntryRow({title: 'Command'});
    const add = new Gtk.Button({
        label: 'Add', halign: Gtk.Align.END, margin_top: 12, sensitive: false, css_classes: ['suggested-action'],
    });
    const form = new Adw.PreferencesGroup({title: 'New command'});
    form.add(name);
    form.add(command);
    form.add(add);

    let rows = [];
    const change = commands => {
        settings.commands = commands;
        save();
        onChange();
        show();
    };
    const show = () => {
        rows.forEach(row => list.remove(row));
        rows = settings.commands.map(item => {
            const row = new Adw.ActionRow({title: item.name, subtitle: item.command, use_markup: false});
            const remove = new Gtk.Button({
                icon_name: 'user-trash-symbolic', tooltip_text: 'Remove', valign: Gtk.Align.CENTER, css_classes: ['flat'],
            });
            remove.connect('clicked', () => change(settings.commands.filter(({id}) => id !== item.id)));
            row.add_suffix(remove);
            list.add(row);
            return row;
        });
    };
    show();

    const check = () => (add.sensitive = Boolean(name.text.trim() && command.text.trim()));
    name.connect('changed', check);
    command.connect('changed', check);
    add.connect('clicked', () => {
        change([...settings.commands, {id: GLib.uuid_string_random(), name: name.text.trim(), command: command.text.trim()}]);
        name.text = command.text = '';
    });

    const page = new Adw.PreferencesPage();
    page.add(list);
    page.add(form);
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({title: 'Phone commands', child: view, content_width: 460, content_height: 520});
    dialog.present(parent);
    return {dialog, name, command, add, rows: () => rows};
}
