package io.github.kushalshah0.palmdeck;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Sends the clipboard. Android only lets an app read it while it is in front, so this is, for a moment. */
public final class CopyActivity extends Activity {
    @Override
    public void onWindowFocusChanged(boolean focused) {
        if (!focused || isFinishing())
            return;
        Toast.makeText(this, send(), Toast.LENGTH_SHORT).show();
        finish();
        overridePendingTransition(0, 0);
    }

    private String send() {
        ClipData clip = getSystemService(ClipboardManager.class).getPrimaryClip();
        CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).coerceToText(this);
        if (text == null || text.length() == 0)
            return "Nothing copied yet";
        try {
            Outbox.add(this, Outbox.COPY, null, new ByteArrayInputStream(text.toString().getBytes(StandardCharsets.UTF_8)));
        } catch (IOException e) {
            return "Couldn’t send the clipboard: " + e.getMessage();
        }
        return Server.connected() ? "Copied to " + App.computer(this) : "Will be copied when PalmDeck is open on " + App.computer(this);
    }
}
