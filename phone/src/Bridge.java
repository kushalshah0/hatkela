package io.github.kushalshah0.palmdeck;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Process;
import android.os.SystemClock;
import android.util.Base64;
import java.nio.charset.StandardCharsets;

/** How PalmDeck on the computer greets this app: with adb's "content" command. */
public final class Bridge extends ContentProvider {
    /** When the computer last said hello, on SystemClock.elapsedRealtime(). */
    static volatile long lastHello = Long.MIN_VALUE / 2;

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("settings", Context.MODE_PRIVATE);
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    /**
     * "hello", with the computer's name; "home" says that this Wi-Fi is one to
     * reconnect on. "press", with a notification's key, the "number" of its
     * button and an "answer" in Base64.
     */
    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        if (Binder.getCallingUid() != Process.SHELL_UID) // Only adb gets in
            throw new SecurityException("Only for PalmDeck");
        long identity = Binder.clearCallingIdentity();
        try {
            if ("press".equals(method)) {
                Replies.press(arg, extras.getInt("number"), new String(
                        Base64.decode(extras.getString("answer", ""), Base64.DEFAULT), StandardCharsets.UTF_8));
                return null;
            }
            settings(getContext()).edit().putString("computer", arg).apply();
            lastHello = SystemClock.elapsedRealtime();
            if (extras != null && extras.getBoolean("home"))
                Reconnect.remember(getContext());
            Reconnect.listenOnce(getContext());
        } finally {
            Binder.restoreCallingIdentity(identity);
        }
        return null;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public String getType(Uri uri) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
