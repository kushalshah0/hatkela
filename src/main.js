import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import 'gi://Gtk?version=4.0';
import system from 'system';

import {APP_ID, APP_NAME} from './config.js';
import {MainWindow} from './window.js';

GLib.set_prgname(APP_ID); // Lets the dock match the window to its icon
GLib.set_application_name(APP_NAME);
const app = new Adw.Application({application_id: APP_ID});
// The window can be hidden, waiting for alerts.
app.add_main_option('hidden', 0, GLib.OptionFlags.NONE, GLib.OptionArg.NONE, 'Start without the window', null);
let isHidden = false;
app.connect('handle-local-options', (_app, options) => {
    isHidden = options.contains('hidden');
    return -1; // Go on as usual
});
app.connect('activate', () => {
    const window = app.get_windows()[0] ?? new MainWindow(app);
    if (!isHidden)
        window.present();
    isHidden = false;
});
app.set_accels_for_action('win.quit', ['<Control>q']);
system.exit(await app.runAsync([system.programInvocationName, ...ARGV]));
