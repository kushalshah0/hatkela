import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

/** A small window to answer a message. `send` gets the answer and can fail. */
export function askReply(application, {title, text}, name, send) {
    const message = new Gtk.Label({
        label: text, wrap: true, xalign: 0, css_classes: ['bubble'], halign: Gtk.Align.START,
    });
    const problem = new Gtk.Label({visible: false, xalign: 0, css_classes: ['error', 'caption']});
    const entry = new Gtk.Entry({placeholder_text: 'Write a reply', hexpand: true, activates_default: true});
    const button = new Gtk.Button({label: 'Send', css_classes: ['suggested-action'], sensitive: false});
    entry.connect('changed', () => (button.sensitive = Boolean(entry.text.trim())));

    const row = new Gtk.Box({spacing: 6});
    row.append(entry);
    row.append(button);
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL, spacing: 12,
        margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 12,
    });
    box.append(new Gtk.ScrolledWindow({
        child: message, hscrollbar_policy: Gtk.PolicyType.NEVER, propagate_natural_height: true,
        max_content_height: 240, visible: Boolean(text),
    }));
    box.append(row);
    box.append(problem);

    const page = new Adw.ToolbarView({content: box});
    page.add_top_bar(new Adw.HeaderBar({title_widget: new Adw.WindowTitle({title: title || name, subtitle: title ? name : ''})}));
    const window = new Adw.Window({
        application, title: `Reply to ${title || name}`, content: page, default_width: 420, resizable: false,
        default_widget: button,
    });
    button.connect('clicked', async () => {
        button.sensitive = entry.sensitive = false;
        button.label = 'Sending…';
        try {
            await send(entry.text.trim());
            window.close();
        } catch (error) {
            logError(error);
            problem.label = 'Couldn’t send it. The message may be gone from the phone’s notifications.';
            problem.visible = true;
            button.label = 'Send';
            button.sensitive = entry.sensitive = true;
        }
    });
    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_keys, key) => {
        if (key !== Gdk.KEY_Escape)
            return false;
        window.close();
        return true;
    });
    window.add_controller(keys);
    window.present();
    entry.grab_focus();
    return {window, entry, button, problem};
}
