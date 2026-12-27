package io.github.kushalshah0.palmdeck;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Reads notifications for the computer and presses their buttons, such as
 * Reply. Because of this access Android also keeps the app running.
 */
public final class Replies extends NotificationListenerService {
    private static volatile Replies instance;
    private int level = -1;
    private boolean charging;
    private final BroadcastReceiver battery = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent state) { // Also for its temperature and more
            boolean plugged = state.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            int now = state.getIntExtra(BatteryManager.EXTRA_LEVEL, 0);
            if (now != level || plugged != charging)
                Server.event("battery");
            level = now;
            charging = plugged;
        }
    };
    private AudioManager.OnModeChangedListener calls;

    @Override
    public void onCreate() {
        super.onCreate();
        registerReceiver(battery, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (Build.VERSION.SDK_INT >= 31) {
            AudioManager audio = getSystemService(AudioManager.class);
            calls = mode -> Phone.onCallChange(audio);
            audio.addOnModeChangedListener(getMainExecutor(), calls);
        }
    }

    @Override
    public void onDestroy() {
        unregisterReceiver(battery);
        if (calls != null)
            getSystemService(AudioManager.class).removeOnModeChangedListener(calls);
        super.onDestroy();
    }

    @Override
    public void onListenerConnected() {
        instance = this;
        Server.event("notification");
    }

    @Override
    public void onListenerDisconnected() {
        instance = null;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification notification) {
        if (isCall(notification) && calls == null)
            Phone.onCallChange(getSystemService(AudioManager.class));
        else if (shown(notification))
            Server.event("notification");
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification notification) {
        if (shown(notification))
            Server.event("notification");
    }

    private static boolean isCall(StatusBarNotification notification) {
        return Notification.CATEGORY_CALL.equals(notification.getNotification().category);
    }

    /** Leaves out what always stays, such as music players, and the headers of groups. */
    private boolean shown(StatusBarNotification notification) {
        return !notification.isOngoing() && !notification.getPackageName().equals(getPackageName())
                && (notification.getNotification().flags & Notification.FLAG_GROUP_SUMMARY) == 0;
    }

    private static String text(StatusBarNotification notification, String key) {
        CharSequence text = notification.getNotification().extras.getCharSequence(key);
        return text == null ? "" : text.length() > 1000 ? text.subSequence(0, 1000).toString() : text.toString();
    }

    private static Replies get() {
        Replies replies = instance;
        if (replies == null)
            throw new IllegalStateException("No access to notifications");
        return replies;
    }

    /** Who is calling, or "". */
    static String caller() {
        for (StatusBarNotification notification : get().getActiveNotifications())
            if (isCall(notification))
                return text(notification, Notification.EXTRA_TITLE);
        return "";
    }

    static void setSilent(boolean on) {
        get().requestInterruptionFilter(on ? INTERRUPTION_FILTER_NONE : INTERRUPTION_FILTER_ALL);
    }

    /** The field to type an answer into, or null. */
    private static RemoteInput field(Notification.Action action) {
        if (action.getRemoteInputs() != null)
            for (RemoteInput input : action.getRemoteInputs())
                if (input.getAllowFreeFormInput())
                    return input;
        return null;
    }

    /** Leaves out what opens the app or needs the phone unlocked. */
    private static boolean usable(Notification.Action action) {
        return action.actionIntent != null && action.title != null
                && (Build.VERSION.SDK_INT < 31 || !action.isAuthenticationRequired() && !action.actionIntent.isActivity())
                && (field(action) != null || action.getRemoteInputs() == null || action.getRemoteInputs().length == 0);
    }

    static JSONArray list() throws JSONException {
        Replies replies = get();
        PackageManager apps = replies.getPackageManager();
        RankingMap order = replies.getCurrentRanking();
        JSONArray list = new JSONArray();
        for (StatusBarNotification notification : replies.getActiveNotifications()) {
            String title = text(notification, Notification.EXTRA_TITLE);
            String text = text(notification, Notification.EXTRA_TEXT);
            if (!replies.shown(notification) || title.isEmpty() && text.isEmpty())
                continue;
            Ranking ranking = new Ranking();
            boolean quiet = order.getRanking(notification.getKey(), ranking)
                    && ranking.getImportance() < NotificationManager.IMPORTANCE_DEFAULT;
            JSONArray buttons = new JSONArray();
            Notification.Action[] actions = notification.getNotification().actions;
            for (int i = 0; actions != null && i < actions.length; i++)
                if (usable(actions[i]))
                    buttons.put(new JSONObject().put("key", notification.getKey()).put("number", i)
                            .put("isReply", field(actions[i]) != null).put("label", actions[i].title.toString()));
            String name = notification.getPackageName();
            try {
                name = apps.getApplicationLabel(apps.getApplicationInfo(name, 0)).toString();
            } catch (PackageManager.NameNotFoundException e) {
                // Android hides that app from us.
            }
            list.put(new JSONObject().put("key", notification.getKey()).put("app", notification.getPackageName())
                    .put("name", name).put("title", title).put("text", text)
                    .put("time", notification.getNotification().when).put("quiet", quiet)
                    .put("once", (notification.getNotification().flags & Notification.FLAG_ONLY_ALERT_ONCE) != 0)
                    .put("buttons", buttons));
        }
        return list;
    }

    /** Presses a button, with an answer if it has a field for one. */
    static void press(String key, int number, String answer) {
        Replies replies = get();
        for (StatusBarNotification notification : replies.getActiveNotifications(new String[] {key})) {
            Notification.Action[] actions = notification.getNotification().actions;
            if (actions == null || number < 0 || number >= actions.length || !usable(actions[number]))
                break;
            Notification.Action action = actions[number];
            RemoteInput field = field(action);
            Intent intent = new Intent();
            if (field != null) {
                Bundle answers = new Bundle();
                answers.putCharSequence(field.getResultKey(), answer);
                RemoteInput.addResultsToIntent(action.getRemoteInputs(), intent, answers);
            }
            try {
                action.actionIntent.send(replies, 0, intent);
                return;
            } catch (PendingIntent.CanceledException e) {
                break;
            }
        }
        throw new IllegalStateException("The notification is gone");
    }
}
