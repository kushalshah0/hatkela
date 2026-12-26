package io.github.kushalshah0.palmdeck;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.RouteInfo;
import android.provider.Settings;
import java.util.HashSet;
import java.util.Set;

/**
 * Android turns wireless debugging off after a restart and when the Wi-Fi
 * changes. This turns it back on, on the networks where PalmDeck was used.
 * Android wakes it for that, so nothing runs in between.
 */
public final class Reconnect extends BroadcastReceiver {
    private static final String WIRELESS_DEBUGGING = "adb_wifi_enabled";

    static boolean allowed(Context context) {
        return context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS)
                == PackageManager.PERMISSION_GRANTED;
    }

    static boolean wanted(Context context) {
        return Bridge.settings(context).getBoolean("reconnect", true);
    }

    private static PendingIntent wake(Context context) {
        // Mutable, because Android adds the network to it.
        return PendingIntent.getBroadcast(context, 0, new Intent(context, Reconnect.class),
                PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
    }

    private static boolean listening;

    static void listenOnce(Context context) {
        if (!listening)
            listen(context);
    }

    /** Asks Android to wake this app when the phone joins a Wi-Fi. */
    static void listen(Context context) {
        ConnectivityManager networks = context.getSystemService(ConnectivityManager.class);
        PendingIntent wake = wake(context);
        networks.unregisterNetworkCallback(wake);
        listening = true;
        if (wanted(context) && allowed(context))
            networks.registerNetworkCallback(new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), wake);
    }

    /** Tells networks apart by address, because reading their name needs the location permission. */
    private static String wifi(Context context) {
        ConnectivityManager networks = context.getSystemService(ConnectivityManager.class);
        for (Network network : networks.getAllNetworks()) {
            NetworkCapabilities is = networks.getNetworkCapabilities(network);
            LinkProperties link = networks.getLinkProperties(network);
            if (is == null || link == null || !is.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || is.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
                continue;
            for (RouteInfo route : link.getRoutes()) {
                if (route.isDefaultRoute() && route.getGateway() instanceof java.net.Inet4Address) {
                    int length = 0;
                    for (LinkAddress address : link.getLinkAddresses())
                        if (address.getAddress() instanceof java.net.Inet4Address)
                            length = address.getPrefixLength();
                    return route.getGateway().getHostAddress() + "/" + length + " " + link.getDomains();
                }
            }
        }
        return null;
    }

    static void remember(Context context) {
        String wifi = wifi(context);
        SharedPreferences settings = Bridge.settings(context);
        Set<String> known = new HashSet<>(settings.getStringSet("networks", new HashSet<>()));
        if (wifi != null && known.add(wifi))
            settings.edit().putStringSet("networks", known).apply();
    }

    static boolean isOn(Context context) {
        return Settings.Global.getInt(context.getContentResolver(), WIRELESS_DEBUGGING, 0) == 1;
    }

    /** On other networks Android would ask whether to allow it, every time. */
    private static boolean turnOn(Context context) {
        String wifi = wifi(context);
        if (wifi == null || !Bridge.settings(context).getStringSet("networks", new HashSet<>()).contains(wifi))
            return false;
        if (!isOn(context))
            Settings.Global.putInt(context.getContentResolver(), WIRELESS_DEBUGGING, 1);
        return true;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!wanted(context) || !allowed(context))
            return;
        if (intent.getAction() != null) // The phone or this app has just started
            listen(context);
        PendingResult result = goAsync();
        new Thread(() -> {
            try {
                // While the Wi-Fi settles, Android can turn it off once more.
                for (int i = 0; i < 4; i++) {
                    turnOn(context);
                    Thread.sleep(2000);
                }
            } catch (InterruptedException e) {
                // Android is stopping the app.
            } finally {
                result.finish();
            }
        }).start();
    }
}
