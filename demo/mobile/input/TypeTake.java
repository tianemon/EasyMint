package app.easymint.demo.typing;

import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

// Test-only input for a disposable Android Studio emulator running the offline
// demo bundle. Send Chinese text directly to the native editor, preserving
// the product keyboard, caret, text size and line wrapping.
public final class TypeTake extends Instrumentation {
    private Bundle spec;

    @Override public void onCreate(Bundle args) {
        spec = args;
        start();
    }

    private AccessibilityNodeInfo editor(AccessibilityNodeInfo node) {
        if (node == null) return null;
        if (node.isEditable() && node.isVisibleToUser() && !node.isPassword()) return node;
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo match = editor(node.getChild(i));
            if (match != null) return match;
        }
        return null;
    }

    private AccessibilityNodeInfo find(UiAutomation ui) {
        for (int i = 0; i < 18; i++) {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root != null && "com.easymint.mobile".contentEquals(root.getPackageName())) {
                AccessibilityNodeInfo input = editor(root);
                if (input != null) return input;
            }
            SystemClock.sleep(80);
        }
        throw new IllegalStateException("Open the empty MiBo composer in the offline demo.");
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            if (!Build.HARDWARE.startsWith("ranchu") && !Build.HARDWARE.startsWith("goldfish"))
                throw new IllegalStateException("Use a disposable Android emulator.");
            UiAutomation ui = getUiAutomation();
            String line = new String(Base64.decode(spec.getString("copy"), Base64.DEFAULT),
                    StandardCharsets.UTF_8);
            AccessibilityNodeInfo input = find(ui);
            // Archived demos still use the single ellipsis.
            String hint = String.valueOf(input.getHintText());
            if (!"给 MiBo 发送消息...".equals(hint) && !"给 MiBo 发送消息…".equals(hint))
                throw new IllegalStateException("Expected the MiBo message field.");
            if (input.getText() != null && input.getText().length() > 0 && !input.isShowingHintText())
                throw new IllegalStateException("Leave existing drafts intact. Start with an empty fixture.");
            input.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            SystemClock.sleep(1650);
            int index = 0;
            for (int end = 0; ; end = line.offsetByCodePoints(end, 1)) {
                String part = line.substring(0, end);
                Bundle args = new Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, part);
                if (!find(ui).performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
                    throw new IllegalStateException("Text input failed");
                // Let React Native settle both the draft and any wrapped lines.
                SystemClock.sleep(860);
                AccessibilityNodeInfo now = find(ui);
                if (end > 0 && !part.contentEquals(now.getText()))
                    throw new IllegalStateException("Uncommitted input at " + index);
                Bitmap snap = ui.takeScreenshot();
                try (OutputStream stream = getContext().openFileOutput("type-" + index + ".png", 0)) {
                    if (!snap.compress(Bitmap.CompressFormat.PNG, 100, stream))
                        throw new IllegalStateException("Could not encode frame " + index);
                } finally {
                    snap.recycle();
                }
                index++;
                if (end == line.length()) break;
            }
            result.putInt("frames", index);
            finish(-1, result);
        } catch (Exception e) {
            result.putString("problem", e.toString());
            finish(0, result);
        }
    }
}
