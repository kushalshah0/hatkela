package io.github.kushalshah0.palmdeck;

import android.content.Context;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * A fast connection to the computer, only while the remote is open. adb carries
 * it. The name and secret of the socket are in a file that only adb can read,
 * so the computer knows it is this app, and we only accept adb.
 */
final class Link {
    interface Listener {
        void onConnected(boolean connected);
        void onMessage(String line);
    }

    private static final int CALL_MS = 3000;
    private final Context context;
    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final LinkedBlockingQueue<String> queue = new LinkedBlockingQueue<>();
    private final String name = "palmdeck-" + random();
    private final String secret = random();
    private LocalServerSocket server;
    private volatile LocalSocket socket;
    private volatile boolean closed;

    Link(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
        new Thread(this::serve).start();
        handler.post(this::call);
    }

    private static String random() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder text = new StringBuilder();
        for (byte b : bytes)
            text.append(String.format("%02x", b));
        return text.toString();
    }

    /** Asks the computer to connect, until it does. */
    private void call() {
        if (closed)
            return;
        if (socket == null)
            Log.i("PalmDeck", "remote");
        handler.postDelayed(this::call, CALL_MS);
    }

    private void serve() {
        try {
            server = new LocalServerSocket(name);
            try (FileOutputStream out = new FileOutputStream(new File(context.getExternalFilesDir(null), "remote"))) {
                out.write((name + " " + secret + "\n").getBytes(StandardCharsets.UTF_8));
            }
            while (!closed) {
                LocalSocket next = server.accept();
                if (next.getPeerCredentials().getUid() != Process.SHELL_UID) {
                    next.close();
                    continue;
                }
                talk(next);
            }
        } catch (IOException e) {
            // Closed.
        }
    }

    private void talk(LocalSocket next) {
        socket = next;
        queue.clear();
        queue.add(secret);
        Thread writer = new Thread(() -> {
            try (OutputStream out = next.getOutputStream()) {
                for (;;)
                    out.write((queue.take() + "\n").getBytes(StandardCharsets.UTF_8));
            } catch (IOException | InterruptedException e) {
                // The connection ended.
            }
        });
        writer.start();
        try (BufferedReader in = new BufferedReader(new InputStreamReader(next.getInputStream(), StandardCharsets.UTF_8))) {
            for (String line; (line = in.readLine()) != null;) {
                String message = line;
                handler.post(() -> {
                    if (!closed) {
                        listener.onConnected(true);
                        listener.onMessage(message);
                    }
                });
            }
        } catch (IOException e) {
            // The computer is gone.
        }
        writer.interrupt();
        socket = null;
        handler.post(() -> {
            if (!closed)
                listener.onConnected(false);
        });
    }

    void send(String message) {
        if (socket != null)
            queue.add(message);
    }

    void close() {
        closed = true;
        handler.removeCallbacksAndMessages(null);
        new File(context.getExternalFilesDir(null), "remote").delete();
        LocalSocket open = socket;
        new Thread(() -> {
            try {
                if (open != null) {
                    open.shutdownInput();
                    open.shutdownOutput();
                    open.close();
                }
                if (server != null) {
                    // Closing alone doesn't wake accept().
                    LocalSocket wake = new LocalSocket();
                    wake.connect(new android.net.LocalSocketAddress(name));
                    wake.close();
                    server.close();
                }
            } catch (IOException e) {
                // It was closed already.
            }
        }).start();
    }
}
