package io.github.kushalshah0.palmdeck;

import android.app.Application;
import android.content.Context;
import android.content.SharedPreferences;

/** Android keeps this app running because it listens to notifications. */
public final class App extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        Server.start(this);
        Debugging.forgetLater(this); // Left on when Android stopped the app
    }

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("settings", Context.MODE_PRIVATE);
    }

    /** The name of the computer that was here last. */
    static String computer(Context context) {
        return settings(context).getString("computer", "your computer");
    }
}
