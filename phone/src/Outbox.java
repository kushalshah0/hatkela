package io.github.kushalshah0.palmdeck;

import android.content.Context;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * What waits to be fetched by the computer, which copies it over adb and then
 * deletes it here. Each item is a folder, named by its number, with one file in
 * it: "f" and the name for a file, or "t" for a text. It is in the app's own
 * folder on the shared storage: adb can read that, other apps can't.
 */
final class Outbox {
    private static long last;

    /** The computer reads the phone's log over adb, so this line is all it takes to call it. */
    static void callComputer() {
        Log.i("PalmDeck", "ready");
    }

    private static File folder(Context context, String name) throws IOException {
        File files = context.getExternalFilesDir(null);
        if (files == null)
            throw new IOException("The storage is not ready");
        return new File(files, name);
    }

    /** Copies it first: the other app only lets us read it for a moment. */
    static synchronized long add(Context context, boolean isText, String name, InputStream in) throws IOException {
        long id = last = Math.max(System.currentTimeMillis(), last + 1);
        File part = folder(context, "part-" + id);
        if (!part.mkdirs())
            throw new IOException("No space");
        try {
            File file = new File(part, isText ? "t" : "f" + clean(name));
            try (OutputStream out = new FileOutputStream(file)) {
                byte[] buffer = new byte[1 << 16];
                for (int n; (n = in.read(buffer)) > 0;)
                    out.write(buffer, 0, n);
            }
            folder(context, "outbox").mkdirs();
            if (!part.renameTo(folder(context, "outbox/" + id)))
                throw new IOException("Could not keep the file");
            return id;
        } finally {
            delete(part); // Only still there if it failed
        }
    }

    /** Names can come from any app: no folders, line breaks or hidden files. */
    private static String clean(String name) {
        String clean = name == null ? "" : name.replaceAll("[/\\\\\\p{Cntrl}]", "_").replaceFirst("^\\.+", "").trim();
        while (clean.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 200)
            clean = clean.substring(clean.offsetByCodePoints(0, 1)); // Keeps the ending
        return clean.isEmpty() ? "file" : clean;
    }

    static boolean waits(Context context, long id) {
        try {
            return folder(context, "outbox/" + id).exists();
        } catch (IOException e) {
            return true;
        }
    }

    private static void delete(File item) {
        File[] files = item.listFiles();
        if (files != null)
            for (File file : files)
                file.delete();
        item.delete();
    }

    private Outbox() {}
}
