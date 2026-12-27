package io.github.kushalshah0.palmdeck;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Controls the computer: touchpad and keyboard, music, slides and commands. */
public final class RemoteActivity extends Activity implements Server.Listener, SensorEventListener {
    private static final int[] TABS = {R.id.tab_touch, R.id.tab_media, R.id.tab_slides, R.id.tab_more};
    private static final int[] PAGES = {R.id.page_touch, R.id.page_media, R.id.page_slides, R.id.page_more};
    private static final int SLIDES = 2;
    private static final float TILT = 900; // Mouse steps for each radian

    private int page;
    private String typed = "";
    private boolean changing;
    private long lastTilt;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.remote);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        for (int i = 0; i < TABS.length; i++) {
            int number = i;
            findViewById(TABS[i]).setOnClickListener(view -> open(number));
        }
        open(state == null ? 0 : state.getInt("page"));
        touch();
        media();
        slides();
        findViewById(R.id.ring).setOnClickListener(view -> send("ring"));
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt("page", page);
    }

    @Override
    protected void onStart() {
        super.onStart();
        Server.listen(this);
    }

    @Override
    protected void onStop() {
        super.onStop();
        point(false);
        send("remote close");
        Server.listen(null);
    }

    private void open(int number) {
        page = number;
        for (int i = 0; i < TABS.length; i++) {
            findViewById(TABS[i]).setSelected(i == number);
            findViewById(PAGES[i]).setVisibility(i == number ? View.VISIBLE : View.GONE);
        }
        if (number != 0)
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(findViewById(R.id.tabs).getWindowToken(), 0);
    }

    private void send(String message) {
        Server.send(message);
    }

    private void press(int id, String message) {
        findViewById(id).setOnClickListener(view -> {
            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
            send(message);
        });
    }

    // --- Touchpad and keyboard ---

    private void touch() {
        this.<Touchpad>findViewById(R.id.touchpad).setListener(new Touchpad.Listener() {
            @Override
            public void onMove(float x, float y) {
                send(String.format(Locale.ROOT, "move %.2f %.2f", x, y));
            }

            @Override
            public void onScroll(float x, float y) {
                send(String.format(Locale.ROOT, "scroll %.2f %.2f", x, y));
            }

            @Override
            public void onButton(int button, boolean down) {
                send("button " + button + " " + (down ? 1 : 0));
            }
        });
        press(R.id.key_escape, "key Escape");
        press(R.id.key_tab, "key Tab");
        press(R.id.key_super, "key Super");
        press(R.id.key_left, "key Left");
        press(R.id.key_up, "key Up");
        press(R.id.key_down, "key Down");
        press(R.id.key_right, "key Right");

        EditText field = findViewById(R.id.keyboard);
        field.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence text, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence text, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable text) {
                if (!changing)
                    type(text.toString());
            }
        });
        field.setOnEditorActionListener((view, action, event) -> {
            if (action == EditorInfo.IME_ACTION_SEND || event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
                send("key Return");
                clear(field);
            }
            return true;
        });
        // Backspace in the empty field deletes on the computer too.
        field.setOnKeyListener((view, key, event) -> {
            if (key != KeyEvent.KEYCODE_DEL || event.getAction() != KeyEvent.ACTION_DOWN || field.length() > 0)
                return false;
            send("key BackSpace");
            return true;
        });
    }

    private void clear(EditText field) {
        changing = true;
        field.setText("");
        typed = "";
        changing = false;
    }

    /** Keyboards also correct what was typed, so take back what is different and type the rest. */
    private void type(String text) {
        int same = 0;
        while (same < typed.length() && same < text.length() && typed.charAt(same) == text.charAt(same))
            same++;
        if (same > 0 && Character.isHighSurrogate(text.charAt(same - 1)))
            same--; // Not half a character
        for (int i = typed.codePointCount(same, typed.length()); i > 0; i--)
            send("key BackSpace");
        if (same < text.length())
            send("type " + Base64.encodeToString(text.substring(same).getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
        typed = text;
    }

    // --- Music ---

    private void media() {
        press(R.id.previous, "media Previous");
        press(R.id.play, "media PlayPause");
        press(R.id.next, "media Next");
        findViewById(R.id.cover).setClipToOutline(true);
        this.<SeekBar>findViewById(R.id.volume).setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int level, boolean byUser) {
                if (byUser)
                    send("volume " + level);
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {}

            @Override
            public void onStopTrackingTouch(SeekBar bar) {}
        });
    }

    private void showMedia(JSONObject media) {
        String title = media.optString("title");
        ((TextView) findViewById(R.id.song)).setText(title.isEmpty() ? "Nothing is playing" : title);
        TextView artist = findViewById(R.id.artist);
        artist.setText(media.optString("artist"));
        artist.setVisibility(artist.length() == 0 ? View.INVISIBLE : View.VISIBLE);
        boolean playing = media.optBoolean("playing");
        ImageButton play = findViewById(R.id.play);
        play.setImageResource(playing ? R.drawable.pause : R.drawable.play);
        play.setContentDescription(playing ? "Pause" : "Play");
        SeekBar volume = findViewById(R.id.volume);
        if (!volume.isPressed())
            volume.setProgress(media.optInt("volume"));
    }

    private void showCover(String cover) {
        ImageView view = findViewById(R.id.cover);
        byte[] bytes = Base64.decode(cover, Base64.DEFAULT);
        Bitmap picture = bytes.length == 0 ? null : BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        if (picture == null)
            view.setImageResource(R.drawable.note);
        else
            view.setImageBitmap(picture);
        view.setScaleType(picture == null ? ImageView.ScaleType.CENTER : ImageView.ScaleType.CENTER_CROP);
    }

    // --- Slides ---

    private void slides() {
        press(R.id.slide_next, "key Next");
        press(R.id.slide_previous, "key Prior");
        press(R.id.slide_start, "key F5");
        press(R.id.slide_end, "key Escape");
        findViewById(R.id.point).setOnTouchListener((view, event) -> {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN)
                point(true);
            else if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL)
                point(false);
            view.setPressed(event.getActionMasked() != MotionEvent.ACTION_UP);
            return true;
        });
    }

    /** While held, turning the phone moves the mouse. */
    private void point(boolean on) {
        SensorManager sensors = getSystemService(SensorManager.class);
        sensors.unregisterListener(this);
        lastTilt = 0;
        Sensor turn = sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
        findViewById(R.id.point).setEnabled(turn != null);
        if (on && turn != null)
            sensors.registerListener(this, turn, SensorManager.SENSOR_DELAY_GAME);
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (lastTilt != 0) {
            float seconds = (event.timestamp - lastTilt) / 1e9f;
            send(String.format(Locale.ROOT, "move %.2f %.2f",
                    -event.values[2] * seconds * TILT, -event.values[0] * seconds * TILT));
        }
        lastTilt = event.timestamp;
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    /** The volume keys change slides on that page, and the computer's volume on the others. */
    @Override
    public boolean onKeyDown(int key, KeyEvent event) {
        if (key != KeyEvent.KEYCODE_VOLUME_UP && key != KeyEvent.KEYCODE_VOLUME_DOWN)
            return super.onKeyDown(key, event);
        boolean up = key == KeyEvent.KEYCODE_VOLUME_UP;
        if (page == SLIDES) {
            if (event.getRepeatCount() == 0)
                send(up ? "key Prior" : "key Next");
        } else {
            SeekBar volume = findViewById(R.id.volume);
            volume.setProgress(volume.getProgress() + (up ? 5 : -5));
            send("volume " + volume.getProgress());
        }
        return true;
    }

    @Override
    public boolean onKeyUp(int key, KeyEvent event) {
        return key == KeyEvent.KEYCODE_VOLUME_UP || key == KeyEvent.KEYCODE_VOLUME_DOWN || super.onKeyUp(key, event);
    }

    // --- Commands ---

    private void showCommands(JSONArray commands) throws JSONException {
        LinearLayout list = findViewById(R.id.commands);
        list.removeAllViews();
        for (int i = 0; i < commands.length(); i++) {
            JSONObject command = commands.getJSONObject(i);
            Button button = (Button) getLayoutInflater().inflate(R.layout.command, list, false);
            button.setText(command.getString("name"));
            String id = command.getString("id");
            button.setOnClickListener(view -> {
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                send("run " + id);
            });
            list.addView(button);
        }
    }

    // --- The computer ---

    @Override
    public void onConnected(boolean connected) {
        TextView status = findViewById(R.id.remote_status);
        if (connected)
            send("remote open");
        status.setText(connected ? App.computer(this) : "Open PalmDeck on " + App.computer(this));
        findViewById(R.id.remote_dot).getBackground().mutate().setTint(getColor(connected ? R.color.good : R.color.dim));
        ViewGroup pages = findViewById(R.id.pages);
        pages.setAlpha(connected ? 1 : .45f);
    }

    @Override
    public void onMessage(JSONObject message) {
        try {
            if (message.has("refused"))
                this.<TextView>findViewById(R.id.remote_status).setText("Turned off in PalmDeck’s menu on " + App.computer(this));
            if (message.has("media"))
                showMedia(message.getJSONObject("media"));
            if (message.has("cover"))
                showCover(message.getString("cover"));
            if (message.has("ringing"))
                ((Button) findViewById(R.id.ring)).setText(message.getBoolean("ringing") ? "Stop ringing" : "Ring my computer");
            if (message.has("commands"))
                showCommands(message.getJSONArray("commands"));
        } catch (JSONException e) {
            // From a newer PalmDeck.
        }
    }
}
