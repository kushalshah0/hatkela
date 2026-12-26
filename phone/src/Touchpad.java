package io.github.kushalshah0.palmdeck;

import android.content.Context;
import android.util.AttributeSet;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;

/**
 * One finger moves, two scroll. Tapping with one, two or three fingers is a
 * left, right or middle click. Tap and then drag holds the left button.
 */
public final class Touchpad extends View {
    interface Listener {
        void onMove(float x, float y);
        void onScroll(float x, float y);
        void onButton(int button, boolean down);
    }

    static final int LEFT = 1, MIDDLE = 2, RIGHT = 3;
    private static final int TAP_MS = 220;
    private final float density = getResources().getDisplayMetrics().density;
    private final int slop = ViewConfiguration.get(getContext()).getScaledTouchSlop();
    private Listener listener;
    private float x, y, startX, startY;
    private long downAt, lastTap;
    private int fingers;
    private boolean moved, dragging;

    public Touchpad(Context context, AttributeSet attributes) {
        super(context, attributes);
    }

    void setListener(Listener listener) {
        this.listener = listener;
    }

    /** The middle of the fingers, without the one being lifted. */
    private void middle(MotionEvent event) {
        int lifted = event.getActionMasked() == MotionEvent.ACTION_POINTER_UP ? event.getActionIndex() : -1;
        float sumX = 0, sumY = 0;
        int count = 0;
        for (int i = 0; i < event.getPointerCount(); i++) {
            if (i == lifted)
                continue;
            sumX += event.getX(i);
            sumY += event.getY(i);
            count++;
        }
        x = sumX / count;
        y = sumY / count;
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                middle(event);
                startX = x;
                startY = y;
                downAt = event.getEventTime();
                fingers = 1;
                moved = false;
                if (downAt - lastTap < TAP_MS) {
                    dragging = true;
                    listener.onButton(LEFT, true);
                }
                return true;
            case MotionEvent.ACTION_POINTER_DOWN:
                fingers = Math.max(fingers, event.getPointerCount());
                middle(event);
                if (!moved) {
                    startX = x;
                    startY = y;
                }
                return true;
            case MotionEvent.ACTION_POINTER_UP:
                middle(event);
                return true;
            case MotionEvent.ACTION_MOVE:
                move(event);
                return true;
            case MotionEvent.ACTION_UP:
                boolean tap = !moved && event.getEventTime() - downAt < TAP_MS;
                if (dragging) {
                    dragging = false;
                    listener.onButton(LEFT, false);
                    if (tap) // A double click: the first tap was one already
                        lastTap = 0;
                } else if (tap) {
                    int button = fingers == 1 ? LEFT : fingers == 2 ? RIGHT : MIDDLE;
                    listener.onButton(button, true);
                    listener.onButton(button, false);
                    performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                    lastTap = button == LEFT ? event.getEventTime() : 0;
                }
                performClick();
                return true;
            case MotionEvent.ACTION_CANCEL:
                if (dragging)
                    listener.onButton(LEFT, false);
                dragging = false;
                return true;
            default:
                return super.onTouchEvent(event);
        }
    }

    private void move(MotionEvent event) {
        float oldX = x, oldY = y;
        middle(event);
        if (!moved && Math.hypot(x - startX, y - startY) < slop)
            return;
        moved = true;
        float dx = (x - oldX) / density, dy = (y - oldY) / density;
        if (event.getPointerCount() >= 2) {
            listener.onScroll(-dx, -dy);
            return;
        }
        if (fingers > 1 && !dragging)
            return; // One finger of a scroll is still down
        float speed = (float) Math.hypot(dx, dy); // Fast moves go further
        float gain = 1.3f + Math.min(speed / 8, 2.2f);
        listener.onMove(dx * gain, dy * gain);
    }
}
