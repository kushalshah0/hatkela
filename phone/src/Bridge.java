package io.github.kushalshah0.palmdeck;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Process;
import android.util.Base64;
import java.nio.charset.StandardCharsets;

/** How a computer that is allowed to debug this phone gets a key to the link, with adb's "content" command. */
public final class Bridge extends ContentProvider {
    @Override
    public boolean onCreate() {
        return true;
    }

    /** "pair", with the computer's own number and its "name" in Base64. The answer is JSON in Base64. */
    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        if (Binder.getCallingUid() != Process.SHELL_UID) // Only adb gets in
            throw new SecurityException("Only for PalmDeck");
        if (!"pair".equals(method) || arg == null || extras == null)
            return null;
        long identity = Binder.clearCallingIdentity();
        try {
            String name = new String(Base64.decode(extras.getString("name"), Base64.DEFAULT), StandardCharsets.UTF_8);
            Bundle answer = new Bundle();
            answer.putString("link", Base64.encodeToString(Server.pair(getContext(), arg, name).toString()
                    .getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
            Debugging.takeOver(getContext());
            return answer;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        } finally {
            Binder.restoreCallingIdentity(identity);
        }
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
