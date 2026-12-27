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
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final int ASK_MS = 4000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ask = this::ask;
    private long opened;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.main);
        Switch debugging = findViewById(R.id.debugging);
        debugging.setChecked(Debugging.wanted(this));
        debugging.setOnCheckedChangeListener((view, on) ->
                App.settings(this).edit().putBoolean("debugging", on).apply());
        findViewById(R.id.debugging_row).setOnClickListener(view -> debugging.toggle());
        findViewById(R.id.remote).setOnClickListener(view -> startActivity(new Intent(this, RemoteActivity.class)));
        findViewById(R.id.connect).setOnClickListener(view -> {
            try {
                Debugging.letIn(this);
                Toast.makeText(this, "Now open PalmDeck on your computer", Toast.LENGTH_LONG).show();
            } catch (IllegalStateException e) {
                Toast.makeText(this, e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        findViewById(R.id.copy).setOnClickListener(view -> startActivity(new Intent(this, CopyActivity.class)));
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

    /** Shows whether the computer is there, while this page is open. */
    private void ask() {
        long now = SystemClock.elapsedRealtime();
        boolean connected = Server.connected();
        String computer = App.settings(this).getString("computer", null);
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
            text.setText(computer == null ? "Choose “Add phone app” in PalmDeck’s menu on your computer."
                    : "Open PalmDeck on " + computer + ", on the same Wi-Fi.");
        }
        text.setVisibility(text.length() == 0 ? View.GONE : View.VISIBLE);
        findViewById(R.id.dot).getBackground().mutate().setTint(getColor(connected ? R.color.good : R.color.dim));

        findViewById(R.id.connect).setVisibility(!connected && now - opened >= ASK_MS && Debugging.allowed(this)
                ? View.VISIBLE : View.GONE);
        handler.postDelayed(ask, 1000);
    }
}
