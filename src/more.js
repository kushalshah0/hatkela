import Gtk from 'gi://Gtk?version=4.0';

/** The "Show more" button under a list. */
export function moreButton(onClick, label = 'Show more') {
    const button = new Gtk.Button({
        label, halign: Gtk.Align.CENTER, visible: false, css_classes: ['flat'],
        margin_top: 4, margin_bottom: 6,
    });
    button.connect('clicked', async () => {
        button.sensitive = false; // Until the next part is there
        try {
            await onClick();
        } finally {
            button.sensitive = true;
        }
    });
    return button;
}

/** A scrolling list with a button that stays below it. */
export function withMore(list, button) {
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    box.append(new Gtk.ScrolledWindow({
        child: list, hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true,
    }));
    box.append(button);
    return box;
}
