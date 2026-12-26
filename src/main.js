import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import 'gi://Gtk?version=4.0';
import system from 'system';

import {APP_ID, APP_NAME} from './config.js';
import {MainWindow} from './window.js';

GLib.set_prgname(APP_ID); // Lets the dock match the window to its icon
GLib.set_application_name(APP_NAME);
const app = new Adw.Application({application_id: APP_ID});
app.connect('activate', () => (app.active_window ?? new MainWindow(app)).present());
system.exit(await app.runAsync([system.programInvocationName, ...ARGV]));
