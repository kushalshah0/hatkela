package io.github.kushalshah0.palmdeck;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import android.util.Log;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The encrypted link with the computer, over Wi-Fi. The computer knows our
 * certificate and we know its secret: both are exchanged once over adb, see
 * Bridge. A connection starts with a line of JSON that has the secret. Then it
 * either stays open for messages, or carries one file.
 */
final class Server {
    /** Gets what the computer says while a page is open. Called on the main thread. */
    interface Listener {
        void onConnected(boolean connected);
        void onMessage(JSONObject message);
    }

    private static final int PORT = 47110;
    private static final int FIRST_LINE_MS = 8000;
    private static final int LINE_LIMIT = 1 << 20;
    private static final int CONNECTIONS = 24;
    private static final String KEY = "link";

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Map<String, Connection> computers = new ConcurrentHashMap<>();
    private static final AtomicInteger open = new AtomicInteger();
    private static volatile int port;
    private static volatile Listener listener;

    private Server() {}

    static void start(Context context) {
        new Thread(() -> {
            try {
                SSLContext tls = tls();
                ServerSocket server;
                try {
                    server = new ServerSocket(PORT);
                } catch (IOException e) {
                    server = new ServerSocket(0); // Another app has it
                }
                synchronized (Server.class) {
                    port = server.getLocalPort();
                    Server.class.notifyAll();
                }
                announce(context);
                for (;;) {
                    Socket socket = server.accept();
                    if (open.incrementAndGet() > CONNECTIONS) {
                        open.decrementAndGet();
                        socket.close();
                        continue;
                    }
                    new Thread(() -> {
                        try {
                            serve(context, tls, socket);
                        } catch (IOException | JSONException | RuntimeException e) {
                            Log.w("PalmDeck", "A connection ended: " + e); // Not ours, or it just left
                        } finally {
                            open.decrementAndGet();
                        }
                    }).start();
                }
            } catch (IOException | GeneralSecurityException e) {
                Log.e("PalmDeck", "No link", e);
            }
        }).start();
    }

    // --- Who we are ---

    private static KeyStore keys() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (!keys.containsAlias(KEY)) {
            KeyPairGenerator maker = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            maker.initialize(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_SIGN)
                    .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256,
                            KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
                    .build());
            maker.generateKeyPair();
        }
        return keys;
    }

    private static synchronized SSLContext tls() throws GeneralSecurityException, IOException {
        KeyManagerFactory managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        managers.init(keys(), null);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(managers.getKeyManagers(), null, null);
        return tls;
    }

    private static String random(int length) {
        byte[] bytes = new byte[length];
        new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE);
    }

    /** What we call ourselves on the Wi-Fi: it says nothing about the phone. */
    private static String service(Context context) {
        SharedPreferences settings = App.settings(context);
        String name = settings.getString("service", null);
        if (name == null)
            settings.edit().putString("service", name = "PalmDeck " + random(6)).apply();
        return name;
    }

    private static void announce(Context context) {
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName(service(context));
        info.setServiceType("_palmdeck._tcp");
        info.setPort(port);
        context.getSystemService(NsdManager.class).registerService(info, NsdManager.PROTOCOL_DNS_SD,
                new NsdManager.RegistrationListener() {
                    @Override
                    public void onServiceRegistered(NsdServiceInfo service) {}

                    @Override
                    public void onRegistrationFailed(NsdServiceInfo service, int error) {
                        main.postDelayed(() -> announce(context), 60000);
                    }

                    @Override
                    public void onServiceUnregistered(NsdServiceInfo service) {}

                    @Override
                    public void onUnregistrationFailed(NsdServiceInfo service, int error) {}
                });
    }

    /** Our address on the Wi-Fi, or "". */
    private static String address(Context context) {
        ConnectivityManager networks = context.getSystemService(ConnectivityManager.class);
        for (Network network : networks.getAllNetworks()) {
            NetworkCapabilities is = networks.getNetworkCapabilities(network);
            LinkProperties link = networks.getLinkProperties(network);
            if (is != null && link != null && is.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    && !is.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
                for (LinkAddress address : link.getLinkAddresses())
                    if (address.getAddress() instanceof Inet4Address)
                        return address.getAddress().getHostAddress();
        }
        return "";
    }

    /** Lets a computer in from now on. Gives what it needs to find and know us. */
    static JSONObject pair(Context context, String id, String name) throws Exception {
        synchronized (Server.class) {
            for (int i = 0; port == 0 && i < 10; i++)
                Server.class.wait(500);
        }
        String secret = random(32);
        context.getSharedPreferences("computers", Context.MODE_PRIVATE).edit().putString(id, secret).commit();
        App.settings(context).edit().putString("computer", name).apply();
        return new JSONObject().put("secret", secret).put("port", port).put("address", address(context))
                .put("service", service(context)).put("cert", Base64.encodeToString(
                        keys().getCertificate(KEY).getEncoded(), Base64.NO_WRAP));
    }

    // --- Connections ---

    private static final class Connection {
        final LinkedBlockingQueue<String> queue = new LinkedBlockingQueue<>();
        final Socket socket;

        Connection(Socket socket) {
            this.socket = socket;
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        for (int next; (next = in.read()) != '\n';) {
            if (next < 0 || line.size() > LINE_LIMIT)
                throw new IOException("No line");
            line.write(next);
        }
        return new String(line.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void writeLine(OutputStream out, String line) throws IOException {
        out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    /** So that a computer that vanished is noticed within minutes. */
    private static void notice(Socket socket) throws IOException {
        socket.setKeepAlive(true);
        socket.setTcpNoDelay(true);
        try (ParcelFileDescriptor file = ParcelFileDescriptor.fromSocket(socket)) {
            Os.setsockoptInt(file.getFileDescriptor(), OsConstants.IPPROTO_TCP, 4, 120); // Seconds of silence
            Os.setsockoptInt(file.getFileDescriptor(), OsConstants.IPPROTO_TCP, 5, 15); // Between tries
            Os.setsockoptInt(file.getFileDescriptor(), OsConstants.IPPROTO_TCP, 6, 4); // Tries
        } catch (ErrnoException e) {
            // The usual two hours, then.
        }
    }

    private static void serve(Context context, SSLContext tls, Socket raw) throws IOException, JSONException {
        InetAddress from = raw.getInetAddress();
        try (Socket plain = raw) {
            if (!from.isSiteLocalAddress() && !from.isLinkLocalAddress() && !from.isLoopbackAddress())
                return; // Only from the same network
            plain.setSoTimeout(FIRST_LINE_MS);
            notice(plain);
            SSLSocket socket = (SSLSocket) tls.getSocketFactory().createSocket(plain, null, plain.getPort(), true);
            socket.setUseClientMode(false);
            socket.startHandshake();
            InputStream in = new BufferedInputStream(socket.getInputStream(), 1 << 16);
            OutputStream out = socket.getOutputStream();
            JSONObject hello = new JSONObject(readLine(in));
            String id = hello.getString("id");
            String secret = context.getSharedPreferences("computers", Context.MODE_PRIVATE).getString(id, null);
            if (secret == null || !MessageDigest.isEqual(secret.getBytes(StandardCharsets.UTF_8),
                    hello.getString("secret").getBytes(StandardCharsets.UTF_8))) {
                writeLine(out, "{\"unknown\":true}");
                return;
            }
            if (hello.has("get")) {
                give(context, hello.getLong("get"), in, out);
            } else if (hello.has("put")) {
                plain.setSoTimeout(60000);
                Phone.save(context, hello.getString("put"), hello.getLong("size"), in);
                writeLine(out, "{\"saved\":true}");
            } else {
                plain.setSoTimeout(0);
                App.settings(context).edit().putString("computer", hello.getString("name")).apply();
                talk(context, id, new Connection(plain), in, out);
            }
        }
    }

    /** Sends a file of the outbox. It leaves the phone once the computer has it all. */
    private static void give(Context context, long id, InputStream in, OutputStream out) throws IOException {
        File file = Outbox.file(context, id);
        if (file == null)
            throw new IOException("Gone");
        try (InputStream from = new FileInputStream(file)) {
            byte[] buffer = new byte[1 << 16];
            for (int n; (n = from.read(buffer)) > 0;)
                out.write(buffer, 0, n);
            out.flush();
        }
        if ("done".equals(readLine(in)))
            Outbox.remove(context, id);
    }

    private static void talk(Context context, String id, Connection connection, InputStream in, OutputStream out)
            throws IOException, JSONException {
        connection.queue.add(new JSONObject().put("hello", new JSONObject()
                .put("name", Phone.name(context)).put("sdk", Build.VERSION.SDK_INT)
                .put("version", Phone.version(context)).put("address", address(context))).toString());
        Thread writer = new Thread(() -> {
            try {
                for (;;)
                    writeLine(out, connection.queue.take());
            } catch (IOException | InterruptedException e) {
                close(connection);
            }
        });
        writer.start();
        Connection old = computers.put(id, connection);
        if (old != null)
            close(old);
        tell(null);
        Debugging.keep();
        try {
            for (;;) {
                JSONObject message = new JSONObject(readLine(in));
                if (message.has("do"))
                    connection.queue.add(answer(context, message));
                else
                    tell(message);
            }
        } finally {
            writer.interrupt();
            computers.remove(id, connection);
            tell(null);
            if (!connected())
                Debugging.forgetLater(context);
        }
    }

    private static String answer(Context context, JSONObject message) throws JSONException {
        JSONObject answer = new JSONObject().put("id", message.getInt("id"));
        try {
            Object result = Phone.run(context, message.getString("do"), message);
            answer.put("result", result == null ? JSONObject.NULL : result);
        } catch (Exception e) {
            answer.put("error", String.valueOf(e.getMessage()));
        }
        return answer.toString();
    }

    private static void close(Connection connection) {
        try {
            connection.socket.close();
        } catch (IOException e) {
            // It was closed already.
        }
    }

    /** Tells the open page what the computer said, or with null that it came or left. */
    private static void tell(JSONObject message) {
        main.post(() -> {
            if (listener == null)
                return;
            if (message == null)
                listener.onConnected(connected());
            else
                listener.onMessage(message);
        });
    }

    static boolean connected() {
        return !computers.isEmpty();
    }

    /** Use null to stop listening. */
    static void listen(Listener next) {
        listener = next;
        if (next != null)
            next.onConnected(connected());
    }

    static void send(String line) {
        for (Connection connection : computers.values())
            connection.queue.add(line);
    }

    /** Tells the computer that something changed: it then asks for it. */
    static void event(String name) {
        send("{\"event\":\"" + name + "\"}");
    }
}
