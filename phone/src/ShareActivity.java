package io.github.kushalshah0.palmdeck;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Sends what another app shares, and shows how it goes. */
public final class ShareActivity extends Activity {
    private static final int ANSWER_MS = 8000; // Then it waits in the outbox
    private static final int CALL_MS = 3000;
    private volatile boolean closed;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.share);
        Window window = getWindow();
        WindowManager.LayoutParams place = window.getAttributes();
        place.gravity = Gravity.BOTTOM;
        place.y = Math.round(24 * getResources().getDisplayMetrics().density);
        place.width = Math.min(getResources().getDisplayMetrics().widthPixels
                - 2 * Math.round(16 * getResources().getDisplayMetrics().density),
                Math.round(480 * getResources().getDisplayMetrics().density));
        window.setAttributes(place);

        Intent intent = getIntent();
        if (state != null) { // Made again by Android: it was sent already
            finish();
            return;
        }
        new Thread(() -> send(intent)).start();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        closed = true;
    }

    private static Set<Uri> files(Intent intent) {
        Set<Uri> files = new LinkedHashSet<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            List<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null)
                files.addAll(streams);
        } else if (intent.getParcelableExtra(Intent.EXTRA_STREAM) instanceof Uri) {
            files.add(intent.getParcelableExtra(Intent.EXTRA_STREAM));
        }
        ClipData clip = intent.getAction() == null ? intent.getClipData() : null; // From our own page
        if (clip != null)
            for (int i = 0; i < clip.getItemCount(); i++)
                files.add(clip.getItemAt(i).getUri());
        else if (intent.getAction() == null && intent.getData() != null)
            files.add(intent.getData());
        files.remove(null);
        return files;
    }

    private void send(Intent intent) {
        Set<Uri> files = files(intent);
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        List<Long> ids = new ArrayList<>();
        int failed = 0;
        String name = "";
        for (Uri uri : files) {
            name = name(uri);
            show("Sending…", files.size() == 1 ? name : (ids.size() + 1) + " of " + files.size() + " · " + name, true);
            try (InputStream in = open(uri)) {
                ids.add(Outbox.add(this, false, name, in));
                Outbox.callComputer();
            } catch (IOException | RuntimeException e) {
                failed++;
            }
        }
        if (files.isEmpty() && text != null) {
            name = text.toString();
            show("Sending…", name, true);
            try {
                ids.add(Outbox.add(this, true, null,
                        new ByteArrayInputStream(name.getBytes(StandardCharsets.UTF_8))));
                Outbox.callComputer();
            } catch (IOException e) {
                failed++;
            }
        }
        if (ids.isEmpty()) {
            end("Couldn’t send this", failed > 0 ? "The app didn’t share the file, or the phone is full." : "There is nothing to send.");
            return;
        }

        // Each item leaves the outbox once the computer has it.
        String computer = Bridge.settings(this).getString("computer", "your computer");
        long heard = System.currentTimeMillis();
        long called = heard;
        int left = ids.size();
        while (left > 0 && !closed) {
            sleep(150);
            int now = 0;
            for (long id : ids)
                if (Outbox.waits(this, id))
                    now++;
            if (now < left)
                heard = System.currentTimeMillis();
            if (System.currentTimeMillis() - called > CALL_MS) {
                called = System.currentTimeMillis();
                Outbox.callComputer();
            }
            left = now;
            boolean answered = android.os.SystemClock.elapsedRealtime() - Bridge.lastHello < 60000;
            if (System.currentTimeMillis() - heard > ANSWER_MS && !answered) {
                end("Will be sent later", "As soon as PalmDeck is open on " + computer + ".");
                return;
            }
        }
        String what = ids.size() == 1 ? name : ids.size() + " files";
        end(failed == 0 ? "Sent to " + computer : "Sent, but " + failed + " failed", what);
    }

    private InputStream open(Uri uri) throws IOException {
        // Another app must not make us read our own private files.
        if (!"content".equals(uri.getScheme()) || getPackageName().equals(uri.getAuthority()))
            throw new IOException("Not a shared file");
        InputStream in = getContentResolver().openInputStream(uri);
        if (in == null)
            throw new IOException("Nothing to read");
        return in;
    }

    private String name(Uri uri) {
        String name = null;
        try (Cursor cursor = getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst())
                name = cursor.getString(0);
        } catch (RuntimeException e) {
            // The app gives no name.
        }
        if (name == null || name.isEmpty())
            name = uri.getLastPathSegment() == null ? "file" : uri.getLastPathSegment();
        String type = null;
        try {
            type = MimeTypeMap.getSingleton().getExtensionFromMimeType(getContentResolver().getType(uri));
        } catch (RuntimeException e) {
            // Or no type.
        }
        return name.contains(".") || type == null ? name : name + "." + type;
    }

    private void show(String title, String text, boolean busy) {
        runOnUiThread(() -> {
            ((TextView) findViewById(R.id.title)).setText(title);
            ((TextView) findViewById(R.id.text)).setText(text);
            findViewById(R.id.progress).setVisibility(busy ? View.VISIBLE : View.GONE);
        });
    }

    private void end(String title, String text) {
        show(title, text, false);
        sleep(1800);
        runOnUiThread(this::finish);
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
