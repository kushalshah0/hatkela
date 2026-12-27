package io.github.kushalshah0.palmdeck;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

/**
 * Turns wireless debugging on when the computer needs it, and off again. If you
 * turned it on yourself, it stays on.
 */
final class Debugging {
    private static final String WIRELESS = "adb_wifi_enabled";
    private static final int ALONE_MS = 5 * 60000;
    private static final Handler handler = new Handler(Looper.getMainLooper());

    private Debugging() {}

    static boolean allowed(Context context) {
        return context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS)
                == PackageManager.PERMISSION_GRANTED;
    }

    static boolean wanted(Context context) {
        return App.settings(context).getBoolean("debugging", true);
    }

    private static boolean isOn(Context context) {
        return Settings.Global.getInt(context.getContentResolver(), WIRELESS, 0) == 1;
    }

    private static void set(Context context, boolean on) {
        Settings.Global.putInt(context.getContentResolver(), WIRELESS, on ? 1 : 0);
        App.settings(context).edit().putBoolean("ours", on).apply();
    }

    /** It was on for pairing, and is only needed now and then from here. */
    static void takeOver(Context context) {
        if (isOn(context))
            App.settings(context).edit().putBoolean("ours", true).apply();
    }

    static void turn(Context context, boolean on) {
        if (!on) {
            if (App.settings(context).getBoolean("ours", false) && isOn(context) && allowed(context))
                set(context, false);
            return;
        }
        if (isOn(context))
            return;
        if (!wanted(context))
            throw new IllegalStateException("Turned off in PalmDeck on the phone");
        if (!allowed(context))
            throw new IllegalStateException("PalmDeck on the phone may not turn on debugging");
        set(context, true);
    }

    /** For a computer that lost its key to the link: it gets a new one over adb. */
    static void letIn(Context context) {
        turn(context, true);
        if (!Server.connected())
            forgetLater(context);
    }

    static void keep() {
        handler.removeCallbacksAndMessages(null);
    }

    /** The computer left: turn it off unless it comes back soon. */
    static void forgetLater(Context context) {
        keep();
        handler.postDelayed(() -> turn(context, false), ALONE_MS);
    }
}
