package io.github.kushalshah0.palmdeck;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Presses the buttons of notifications for the computer, such as Reply. Which
 * ones there are is kept in a file that only adb can read, without any texts.
 */
public final class Replies extends NotificationListenerService {
    private static volatile Replies instance;
    private String written;

    @Override
    public void onListenerConnected() {
        instance = this;
        write();
    }

    @Override
    public void onListenerDisconnected() {
        instance = null;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification notification) {
        write();
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification notification) {
        write();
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

    /** A line for each button: its number, "reply" or "press", the notification's key and the label. */
    private synchronized void write() {
        StringBuilder list = new StringBuilder();
        try {
            for (StatusBarNotification notification : getActiveNotifications()) {
                Notification.Action[] actions = notification.getNotification().actions;
                if (actions == null || notification.isOngoing() || notification.getKey().matches("(?s).*[\t\n\r].*"))
                    continue;
                for (int i = 0; i < actions.length; i++)
                    if (usable(actions[i]))
                        list.append(i).append('\t').append(field(actions[i]) == null ? "press" : "reply").append('\t')
                                .append(notification.getKey()).append('\t')
                                .append(actions[i].title.toString().replaceAll("\\p{Cntrl}", " ")).append('\n');
            }
        } catch (RuntimeException e) {
            return; // Android has just taken the access away.
        }
        File files = getExternalFilesDir(null);
        if (files == null || list.toString().equals(written))
            return;
        File part = new File(files, "buttons.part");
        try (FileOutputStream out = new FileOutputStream(part)) {
            out.write(list.toString().getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            return;
        }
        if (part.renameTo(new File(files, "buttons")))
            written = list.toString();
    }

    /** Presses a button, with an answer if it has a field for one. */
    static void press(String key, int number, String answer) {
        Replies replies = instance;
        if (replies == null)
            throw new IllegalStateException("No access to notifications");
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
