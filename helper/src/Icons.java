import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.os.Looper;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.FileOutputStream;
import java.io.FileDescriptor;

/**
 * Runs on the phone through adb and prints app icons, so nothing is installed.
 * Usage: Icons <size> <package>... Each icon is written as its package name
 * (length and UTF-8 bytes), then the length and bytes of a PNG.
 */
public final class Icons {
    public static void main(String[] args) throws Exception {
        Looper.prepareMainLooper();
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        Object thread = activityThread.getMethod("systemMain").invoke(null);
        Context context = (Context) activityThread.getMethod("getSystemContext").invoke(thread);
        PackageManager packages = context.getPackageManager();

        try { // Icons that contain text crash without the system fonts.
            Typeface.class.getMethod("loadPreinstalledSystemFontMap").invoke(null);
        } catch (ReflectiveOperationException e) {
            // Before Android 12 they are loaded when first used.
        }

        int size = Integer.parseInt(args[0]);
        DataOutputStream out = new DataOutputStream(
            new BufferedOutputStream(new FileOutputStream(FileDescriptor.out)));
        for (int i = 1; i < args.length; i++) {
            byte[] png;
            try {
                Drawable icon = packages.getApplicationIcon(args[i]);
                Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
                icon.setBounds(0, 0, size, size);
                icon.draw(new Canvas(bitmap));
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, buffer);
                png = buffer.toByteArray();
            } catch (Exception | LinkageError e) {
                continue; // Uninstalled meanwhile, or a broken icon.
            }
            byte[] name = args[i].getBytes("UTF-8");
            out.writeInt(name.length);
            out.write(name);
            out.writeInt(png.length);
            out.write(png);
            out.flush(); // Keeps this one if the next icon crashes.
        }
        System.exit(0); // systemMain leaves threads running.
    }
}
