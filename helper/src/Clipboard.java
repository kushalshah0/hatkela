import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.util.Base64;

import java.io.BufferedReader;
import java.io.InputStreamReader;

/**
 * Runs on the phone through adb while PalmDeck shares the clipboard. Text copied
 * on the phone is printed as a line of Base64; such a line on its input is put
 * on the phone's clipboard. Ends when its input does.
 */
public final class Clipboard {
    private static final int LIMIT = 200_000;
    private static ClipboardManager clipboard;
    private static String last;

    public static void main(String[] args) throws Exception {
        Looper.prepareMainLooper();
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        Object thread = activityThread.getMethod("systemMain").invoke(null);
        Context system = (Context) activityThread.getMethod("getSystemContext").invoke(thread);
        // Android checks who asks: adb is the app called com.android.shell.
        Context context = new ContextWrapper(system) {
            @Override public String getPackageName() { return "com.android.shell"; }
            @Override public String getOpPackageName() { return "com.android.shell"; }
        };
        Handler handler = new Handler(Looper.getMainLooper());
        java.lang.reflect.Constructor<ClipboardManager> make =
            ClipboardManager.class.getDeclaredConstructor(Context.class, Handler.class);
        make.setAccessible(true);
        clipboard = make.newInstance(context, handler);
        clipboard.addPrimaryClipChangedListener(Clipboard::copied);

        new Thread(() -> {
            try (BufferedReader in = new BufferedReader(new InputStreamReader(System.in))) {
                for (String line; (line = in.readLine()) != null;) {
                    String text = new String(Base64.decode(line, Base64.DEFAULT), "UTF-8");
                    handler.post(() -> paste(text));
                }
            } catch (Exception e) {
                // The computer is gone.
            }
            System.exit(0);
        }).start();
        System.out.println("ready");
        Looper.loop();
    }

    private static void copied() {
        ClipData clip = clipboard.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0)
            return;
        PersistableBundle extras = clip.getDescription().getExtras();
        if (extras != null && extras.getBoolean("android.content.extra.IS_SENSITIVE"))
            return; // A password
        CharSequence copied = clip.getItemAt(0).getText();
        String text = copied == null ? "" : copied.toString();
        if (text.isEmpty() || text.length() > LIMIT || text.equals(last))
            return;
        last = text;
        System.out.println(Base64.encodeToString(text.getBytes(java.nio.charset.StandardCharsets.UTF_8), Base64.NO_WRAP));
    }

    private static void paste(String text) {
        if (text.equals(last))
            return;
        last = text;
        ClipData clip = ClipData.newPlainText("PalmDeck", text);
        PersistableBundle extras = new PersistableBundle();
        // Without the preview that Android shows after copying.
        extras.putBoolean("com.android.systemui.SUPPRESS_CLIPBOARD_OVERLAY", true);
        clip.getDescription().setExtras(extras);
        clipboard.setPrimaryClip(clip);
    }
}
