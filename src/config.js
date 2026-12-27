import GLib from 'gi://GLib';

export const APP_NAME = 'PalmDeck';
export const APP_ID = 'io.github.kushalshah0.PalmDeck';

// Set by scripts/build-deb.sh
export const VERSION = 'dev';

export const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.filename_from_uri(import.meta.url)[0]));

const scrcpyDir = GLib.getenv('PALMDECK_SCRCPY_DIR') ?? `${ROOT}/vendor/scrcpy`;
export const ADB = `${scrcpyDir}/adb`;
export const SCRCPY = `${scrcpyDir}/scrcpy`;

export const WEBCAM = GLib.getenv('PALMDECK_WEBCAM'); // Only set by the tests
export const LOOPBACK = GLib.getenv('PALMDECK_LOOPBACK') ?? 'pw-loopback';

export const PHONE_APP = {file: `${ROOT}/phone/palmdeck.apk`, version: `${ROOT}/phone/version`};
export const ICON_HELPER = `${ROOT}/helper/icons.jar`;

export const CONFIG_DIR = `${GLib.get_user_config_dir()}/palmdeck`;
export const CACHE_DIR = `${GLib.get_user_cache_dir()}/palmdeck`;
