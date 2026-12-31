package org.focus.mobile;

import android.app.Activity;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.*;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** The rows hold the original entries. Only Done publishes their new order. */
final class InstanceOrder {
    private final ManagerStyle ui;
    private final Activity owner;
    private final ScrollView scroll;
    private final LinearLayout rows;
    private final int gap, slop;
    private final int[] location = new int[2];
    private View held;
    private int from, to, startScroll;
    private float startY, fingerY;
    private boolean dragging;
    private final Runnable edgeScroll = this::scrollStep;

    InstanceOrder(ManagerStyle ui, JSONArray sites, String current, ArrayList<String> draft,
                  Runnable cancel, Consumer<JSONArray> save) {
        this.ui = ui;
        owner = ui.owner;
        gap = ui.dp(8);
        slop = ViewConfiguration.get(owner).getScaledTouchSlop();
        rows = Views.column(owner);

        LinearLayout root = new LinearLayout(owner);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(ui.canvas);
        LinearLayout header = new LinearLayout(owner);
        header.setGravity(Gravity.CENTER_VERTICAL);
        ui.pad(header, 16, 12);
        header.addView(ui.text("调整顺序", 22, ui.ink, true), new LinearLayout.LayoutParams(0, -2, 1));
        header.addView(ui.button("取消", false, cancel));
        Button done = ui.button("完成", true, () -> {
            if (held != null) return;
            JSONArray next = new JSONArray();
            for (int i = 0; i < rows.getChildCount(); i++) next.put(rows.getChildAt(i).getTag());
            save.accept(next);
        });
        LinearLayout.LayoutParams action = new LinearLayout.LayoutParams(-2, -2);
        action.setMarginStart(gap);
        header.addView(done, action);
        root.addView(header);
        TextView hint = ui.text("拖动左侧手柄调整位置，或点按手柄上移、下移。", 14, ui.muted, false);
        hint.setPadding(ui.dp(20), 0, ui.dp(20), ui.dp(16));
        root.addView(hint);
        scroll = new ScrollView(owner);
        ui.pad(rows, 16, 0);
        scroll.addView(rows);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        for (JSONObject site : restore(sites, draft)) addRow(site, site.optString("id").equals(current));
        Views.install(owner, root);
        Views.systemBars(owner, ui.dark, ui.canvas);
    }

    private ArrayList<JSONObject> restore(JSONArray sites, ArrayList<String> draft) {
        ArrayList<JSONObject> originals = new ArrayList<>();
        HashMap<String, JSONObject> byId = new HashMap<>();
        for (int i = 0; i < sites.length(); i++) {
            JSONObject site = sites.optJSONObject(i);
            originals.add(site);
            byId.put(site.optString("id"), site);
        }
        if (draft == null || draft.size() != sites.length()) return originals;
        ArrayList<JSONObject> restored = new ArrayList<>();
        for (String id : draft) {
            JSONObject site = byId.remove(id);
            if (site == null) return originals;
            restored.add(site);
        }
        return restored;
    }

    ArrayList<String> ids() {
        ArrayList<String> ids = new ArrayList<>();
        for (int i = 0; i < rows.getChildCount(); i++)
            ids.add(((JSONObject) rows.getChildAt(i).getTag()).optString("id"));
        return ids;
    }

    private void addRow(JSONObject site, boolean current) {
        LinearLayout row = new LinearLayout(owner);
        row.setTag(site);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(ui.surface(current ? ui.tint : ui.card, true));
        String name = site.optString("name");
        Button handle = new Button(owner);
        handle.setText("☰");
        handle.setTextColor(ui.accent);
        handle.setTextSize(21);
        handle.setPadding(0, 0, 0, 0);
        handle.setBackgroundResource(android.R.drawable.list_selector_background);
        handle.setContentDescription("移动 " + name);
        handle.setOnClickListener(v -> choices(row, v));
        handle.setOnTouchListener((v, event) -> touch(row, v, event));
        row.addView(handle, ui.dp(56), ui.dp(56));
        LinearLayout text = Views.column(owner);
        text.setPadding(0, ui.dp(12), ui.dp(12), ui.dp(12));
        if (current) text.addView(ui.text("当前实例", 12, ui.accent, true));
        TextView title = ui.text(name, 18, ui.ink, true);
        title.setMaxLines(2); title.setEllipsize(TextUtils.TruncateAt.END);
        text.addView(title);
        TextView address = ui.text(SshSite.description(site), 14, ui.muted, false);
        address.setSingleLine(true); address.setEllipsize(TextUtils.TruncateAt.END);
        text.addView(address);
        row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.bottomMargin = gap;
        rows.addView(row, params);
    }

    private void choices(View row, View handle) {
        int position = rows.indexOfChild(row);
        PopupMenu menu = new PopupMenu(owner, handle);
        if (position > 0) menu.getMenu().add("上移").setOnMenuItemClickListener(item -> {
            move(row, position - 1); return true;
        });
        if (position < rows.getChildCount() - 1) menu.getMenu().add("下移").setOnMenuItemClickListener(item -> {
            move(row, position + 1); return true;
        });
        menu.show();
    }

    private void move(View row, int target) {
        if (rows.indexOfChild(row) == target) return;
        rows.removeView(row);
        rows.addView(row, target);
        row.post(() -> row.requestRectangleOnScreen(new android.graphics.Rect(0, 0, row.getWidth(), row.getHeight())));
    }

    private boolean touch(View row, View handle, MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
            if (held != null) return false;
            held = row;
            from = to = rows.indexOfChild(row);
            startY = fingerY = event.getRawY();
            startScroll = scroll.getScrollY();
            handle.getParent().requestDisallowInterceptTouchEvent(true);
            return true;
        }
        if (held != row) return false;
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_MOVE:
                fingerY = event.getRawY();
                if (!dragging && Math.abs(fingerY - startY) > slop) {
                    dragging = true;
                    held.setElevation(gap);
                }
                if (dragging) {
                    scroll.removeCallbacks(edgeScroll);
                    scrollStep();
                }
                break;
            case MotionEvent.ACTION_UP:
                boolean tapped = !dragging;
                finishDrag(true);
                if (tapped) handle.performClick();
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
            case MotionEvent.ACTION_CANCEL:
                finishDrag(false);
                break;
        }
        return true;
    }

    private void scrollStep() {
        if (!dragging || !scroll.isAttachedToWindow()) return;
        scroll.getLocationOnScreen(location);
        int edge = Math.min(ui.dp(48), scroll.getHeight() / 4);
        float y = fingerY - location[1];
        int dir = y < edge ? -1 : y > scroll.getHeight() - edge ? 1 : 0;
        if (dir != 0 && scroll.canScrollVertically(dir)) {
            scroll.scrollBy(0, dir * ui.dp(7));
            scroll.postOnAnimation(edgeScroll);
        }
        // Keep the touch target attached. Preview the insertion by translating its neighbours.
        float top = held.getTop() + fingerY - startY + scroll.getScrollY() - startScroll;
        top = Math.max(0, Math.min(top, rows.getHeight() - held.getHeight() - gap));
        held.setTranslationY(top - held.getTop());
        int target = from;
        for (int i = 0; i < rows.getChildCount(); i++) {
            View other = rows.getChildAt(i);
            float mid = (other.getTop() + other.getBottom()) / 2f;
            if (i < from && top < mid) target = Math.min(i, target);
            if (i > from && top + held.getHeight() > mid) target = i;
        }
        if (to == target) return;
        to = target;
        int offset = held.getHeight() + gap;
        for (int i = 0; i < rows.getChildCount(); i++) {
            if (i == from) continue;
            int shift = i >= to && i < from ? offset : i > from && i <= to ? -offset : 0;
            rows.getChildAt(i).animate().translationY(shift).setDuration(110).start();
        }
    }

    private void finishDrag(boolean drop) {
        View row = held;
        held = null;
        row.getParent().requestDisallowInterceptTouchEvent(false);
        if (!dragging) return;
        dragging = false;
        scroll.removeCallbacks(edgeScroll);
        row.setElevation(0);
        for (int i = 0; i < rows.getChildCount(); i++) {
            View child = rows.getChildAt(i);
            child.animate().cancel();
            child.setTranslationY(0);
        }
        if (drop) move(row, to);
    }
}
