import GLib from 'gi://GLib';

import {CONFIG_DIR} from './config.js';

const path = `${CONFIG_DIR}/settings.json`;

export const settings = {quality: 'balanced', screenOff: false, favourites: [], lastAddress: null, camera: 'front', microphone: true,
    alerts: true, clipboard: true, toldBackground: false, phones: {}, computer: null,
    remote: true, pauseMusic: true, commands: [
        {id: 'lock', name: 'Lock', command: 'xdg-screensaver lock'},
        {id: 'power', name: 'Shut down', command: 'gnome-session-quit --power-off'}, // Asks first
    ]};

try {
    Object.assign(settings, JSON.parse(
        new TextDecoder().decode(GLib.file_get_contents(path)[1])));
} catch {
    // First run: keep the defaults.
}

export function save() {
    GLib.mkdir_with_parents(CONFIG_DIR, 0o700);
    GLib.file_set_contents(path, JSON.stringify(settings, null, 2));
}
