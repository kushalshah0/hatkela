package io.github.kushalshah0.palmdeck;

import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.provider.MediaStore;
import android.provider.Settings;
import android.telecom.TelecomManager;
import android.view.KeyEvent;
import android.webkit.MimeTypeMap;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the computer can ask for without debugging. */
final class Phone {
    private static final int RING_MS = 60000;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static MediaPlayer bell;
    private static int alarmVolume;
    private static int ringerMode = -1;

    private Phone() {}

    static Object run(Context context, String what, JSONObject with) throws Exception {
        AudioManager audio = context.getSystemService(AudioManager.class);
        switch (what) {
            case "status":
                return status(context, audio);
            case "notifications":
                return Replies.list();
            case "press":
                Replies.press(with.getString("key"), with.getInt("number"), with.getString("answer"));
                return null;
            case "outbox":
                return Outbox.list(context);
            case "volume":
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, with.getInt("level"), 0);
                return audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            case "silent":
                Replies.setSilent(with.getBoolean("on"));
                return null;
            case "ring":
                ring(context, audio, with.getBoolean("on"));
                return null;
            case "media":
                media(audio, with.getString("key"));
                return null;
            case "clipboard":
                context.getSystemService(ClipboardManager.class)
                        .setPrimaryClip(ClipData.newPlainText("PalmDeck", with.getString("text")));
                return null;
            case "call":
                return call(audio);
            case "silence":
                if (audio.getMode() == AudioManager.MODE_RINGTONE && ringerMode < 0) {
                    ringerMode = audio.getRingerMode();
                    audio.setRingerMode(AudioManager.RINGER_MODE_VIBRATE);
                }
                return null;
            case "decline":
                if (audio.getMode() == AudioManager.MODE_RINGTONE)
                    context.getSystemService(TelecomManager.class).endCall();
                return null;
            case "debug":
                Debugging.turn(context, with.getBoolean("on"));
                return null;
            default:
                throw new IllegalArgumentException("Update PalmDeck on the phone");
        }
    }

    static String name(Context context) {
        String name = Settings.Global.getString(context.getContentResolver(), Settings.Global.DEVICE_NAME);
        return name == null || name.isEmpty() ? Build.MODEL : name;
    }

    static long version(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).getLongVersionCode();
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    static JSONObject battery(Intent state) throws JSONException {
        return new JSONObject()
                .put("level", state.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) * 100
                        / Math.max(1, state.getIntExtra(BatteryManager.EXTRA_SCALE, 100)))
                .put("charging", state.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0);
    }

    private static JSONObject status(Context context, AudioManager audio) throws JSONException {
        StatFs disk = new StatFs(Environment.getDataDirectory().getPath());
        return new JSONObject()
                .put("battery", battery(context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED))))
                .put("storage", new JSONObject().put("total", disk.getTotalBytes()).put("free", disk.getAvailableBytes()))
                .put("volume", new JSONObject().put("level", audio.getStreamVolume(AudioManager.STREAM_MUSIC))
                        .put("max", audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)))
                .put("silent", context.getSystemService(NotificationManager.class).getCurrentInterruptionFilter()
                        > NotificationManager.INTERRUPTION_FILTER_ALL);
    }

    private static void media(AudioManager audio, String key) {
        int code = "next".equals(key) ? KeyEvent.KEYCODE_MEDIA_NEXT : "previous".equals(key)
                ? KeyEvent.KEYCODE_MEDIA_PREVIOUS : KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
        audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, code));
        audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, code));
    }

    // --- Calls ---

    private static JSONObject call(AudioManager audio) throws JSONException, InterruptedException {
        int mode = audio.getMode();
        String who = "";
        // The name comes with a notification, a moment after the ringing starts.
        for (int i = 0; mode == AudioManager.MODE_RINGTONE && i < 5 && (who = Replies.caller()).isEmpty(); i++)
            Thread.sleep(200);
        return new JSONObject().put("number", who).put("state", mode == AudioManager.MODE_RINGTONE ? "ringing"
                : mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION ? "active" : "idle");
    }

    static void onCallChange(AudioManager audio) {
        if (ringerMode >= 0 && audio.getMode() != AudioManager.MODE_RINGTONE) {
            audio.setRingerMode(ringerMode); // Only that call was silenced
            ringerMode = -1;
        }
        Server.event("call");
    }

    // --- Ringing ---

    /** Uses the alarm sound, which is heard even when the phone is on silent. */
    private static synchronized void ring(Context context, AudioManager audio, boolean on) throws IOException {
        if (bell != null) {
            bell.release();
            bell = null;
            main.removeCallbacksAndMessages(null);
            audio.setStreamVolume(AudioManager.STREAM_ALARM, alarmVolume, 0);
        }
        if (!on)
            return;
        alarmVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM);
        audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0);
        MediaPlayer next = new MediaPlayer();
        next.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        next.setDataSource(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
        next.setLooping(true);
        next.prepare();
        next.start();
        bell = next;
        main.postDelayed(() -> {
            try {
                ring(context, audio, false);
            } catch (IOException e) {
                // Only starting can fail.
            }
        }, RING_MS);
    }

    // --- Files from the computer ---

    static void save(Context context, String name, long size, InputStream in) throws IOException {
        ContentResolver files = context.getContentResolver();
        ContentValues about = new ContentValues();
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        about.put(MediaStore.Downloads.DISPLAY_NAME, name);
        about.put(MediaStore.Downloads.MIME_TYPE, type == null ? "application/octet-stream" : type);
        about.put(MediaStore.Downloads.IS_PENDING, 1); // Hidden until it is complete
        Uri file = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, about);
        if (file == null)
            throw new IOException("No place for the file");
        try {
            try (OutputStream out = files.openOutputStream(file)) {
                byte[] buffer = new byte[1 << 16];
                for (long left = size; left > 0;) {
                    int n = in.read(buffer, 0, (int) Math.min(left, buffer.length));
                    if (n < 0)
                        throw new IOException("Incomplete");
                    out.write(buffer, 0, n);
                    left -= n;
                }
            }
            about.clear();
            about.put(MediaStore.Downloads.IS_PENDING, 0);
            files.update(file, about, null, null);
        } catch (IOException | RuntimeException e) {
            files.delete(file, null, null);
            throw e;
        }
    }
}
