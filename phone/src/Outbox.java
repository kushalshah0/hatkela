package io.github.kushalshah0.palmdeck;

import android.content.Context;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What waits to be fetched by the computer. Each item is a folder, named by its
 * number, with one file in it, named by its kind and the name.
 */
final class Outbox {
    static final char FILE = 'f', TEXT = 't', COPY = 'c';
    private static long last;

    private Outbox() {}

    private static File folder(Context context) {
        return new File(context.getFilesDir(), "outbox");
    }

    /** Copies it first: the other app only lets us read it for a moment. */
    static synchronized long add(Context context, char kind, String name, InputStream in) throws IOException {
        long id = last = Math.max(System.currentTimeMillis(), last + 1);
        File part = new File(context.getCacheDir(), "part-" + id);
        if (!part.mkdirs())
            throw new IOException("Can’t write on the phone");
        try {
            try (OutputStream out = new FileOutputStream(new File(part, kind + (kind == FILE ? clean(name) : "")))) {
                byte[] buffer = new byte[1 << 16];
                for (int n; (n = in.read(buffer)) > 0;)
                    out.write(buffer, 0, n);
            }
            folder(context).mkdirs();
            if (!part.renameTo(new File(folder(context), Long.toString(id))))
                throw new IOException("Can’t keep the file on the phone");
        } finally {
            delete(part); // Only still there if it failed
        }
        Server.event("outbox");
        return id;
    }

    /** Names can come from any app: no folders, line breaks or hidden files. */
    private static String clean(String name) {
        String clean = name == null ? "" : name.replaceAll("[/\\\\\\p{Cntrl}]", "_").replaceFirst("^\\.+", "").trim();
        while (clean.getBytes(StandardCharsets.UTF_8).length > 200)
            clean = clean.substring(clean.offsetByCodePoints(0, 1)); // Keeps the ending
        return clean.isEmpty() ? "file" : clean;
    }

    static JSONArray list(Context context) throws JSONException {
        JSONArray list = new JSONArray();
        String[] ids = folder(context).list();
        if (ids == null)
            return list;
        Arrays.sort(ids);
        for (String id : ids) {
            File file = file(context, Long.parseLong(id));
            if (file != null)
                list.put(new JSONObject().put("id", Long.parseLong(id)).put("size", file.length())
                        .put("kind", file.getName().substring(0, 1)).put("name", file.getName().substring(1)));
        }
        return list;
    }

    static File file(Context context, long id) {
        File[] files = new File(folder(context), Long.toString(id)).listFiles();
        return files == null || files.length == 0 ? null : files[0];
    }

    static boolean waits(Context context, long id) {
        return file(context, id) != null;
    }

    static void remove(Context context, long id) {
        delete(new File(folder(context), Long.toString(id)));
    }

    private static void delete(File item) {
        File[] files = item.listFiles();
        if (files != null)
            for (File file : files)
                file.delete();
        item.delete();
    }
}
