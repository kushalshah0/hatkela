package io.github.kushalshah0.palmdeck;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.widget.Switch;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private static final int ASK_MS = 4000;
    private static final int FRESH_MS = 12000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ask = this::ask;
    private long opened;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.main);
        Switch reconnect = findViewById(R.id.reconnect);
        reconnect.setChecked(Reconnect.wanted(this));
        reconnect.setOnCheckedChangeListener((view, on) -> {
            Bridge.settings(this).edit().putBoolean("reconnect", on).apply();
            Reconnect.listen(this);
        });
        findViewById(R.id.reconnect_row).setOnClickListener(view -> reconnect.toggle());
        findViewById(R.id.remote).setOnClickListener(view -> startActivity(new Intent(this, RemoteActivity.class)));
        findViewById(R.id.choose).setOnClickListener(view -> startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), 1));
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (result == RESULT_OK && data != null)
            startActivity(new Intent(data).setClass(this, ShareActivity.class)
                    .setAction(null).setFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    @Override
    protected void onResume() {
        super.onResume();
        opened = SystemClock.elapsedRealtime();
        ask();
    }

    @Override
    protected void onPause() {
        super.onPause();
        handler.removeCallbacks(ask);
    }

    /** Calls the computer now and then while this page is open, and shows whether it answers. */
    private void ask() {
        long now = SystemClock.elapsedRealtime();
        boolean connected = now - Bridge.lastHello < FRESH_MS;
        String computer = Bridge.settings(this).getString("computer", null);
        TextView status = findViewById(R.id.status);
        TextView text = findViewById(R.id.status_text);
        if (connected) {
            status.setText("Connected");
            text.setText(computer);
        } else if (now - opened < ASK_MS) {
            status.setText("Looking for your computer…");
            text.setText(computer == null ? "" : computer);
        } else {
            status.setText("Not connected");
            text.setText("Open PalmDeck on your computer, on the same Wi-Fi.");
        }
        text.setVisibility(text.length() == 0 ? View.GONE : View.VISIBLE);
        findViewById(R.id.dot).getBackground().mutate().setTint(getColor(connected ? R.color.good : R.color.dim));

        boolean allowed = Reconnect.allowed(this);
        findViewById(R.id.reconnect).setEnabled(allowed);
        findViewById(R.id.reconnect_row).setEnabled(allowed);
        ((TextView) findViewById(R.id.reconnect_text)).setText(allowed
                ? "Turns wireless debugging back on after a restart, on Wi-Fi where you have used PalmDeck."
                : "Choose “Add phone app” in PalmDeck on your computer to allow this.");
        Outbox.callComputer();
        handler.postDelayed(ask, connected ? ASK_MS : 1000);
    }
}
