package __PACKAGE__.quick;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.FileProvider;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Capture straight from a home-screen widget, without opening LifeOS. A small sheet over the home
 * screen (voice or typing), or the phone's camera for a photo. What you said or snapped goes back to
 * the widget that opened it as a WIDGET_CLICK, so the app's own JavaScript (src/widgets/quick.ts)
 * queues it, sends it and shows Magnus's answer on the widget for a few seconds.
 *
 * Opened by lifeosquick://capture?mode=voice|text|photo&w=Capture|Today|Mic&id=<widgetId>&lang=en-IN
 * Generated into the Android project by plugins/withQuickCapture.js.
 */
public class QuickCaptureActivity extends Activity {
    private static final List<String> WIDGETS = Arrays.asList("Capture", "Today", "Mic");
    private static final int ASK_MIC = 1, ASK_CAMERA = 2, TAKE_PHOTO = 3;
    private static final long MAX_LISTEN_MS = 3 * 60_000;

    // LifeOS dark palette (src/lib/theme.ts)
    private static final int BG = 0xFF0F1620, SURFACE = 0xFF18222E, LINE = 0xFF253242, INK = 0xFFE8EDF3,
        MUTED = 0xFF8D9AA8, ACTION = 0xFFF2B544, LIVE = 0xFFE5484D;

    private String mode = "text", widget = "Capture", lang = "en-IN";
    private int widgetId = -1;
    private File photo;
    private boolean delivered = false;

    // voice
    private SpeechRecognizer recognizer;
    private final StringBuilder finals = new StringBuilder();
    private String partial = "";
    private boolean listening = false, sending = false, editing = false;
    private long startedAt;
    private final Handler main = new Handler(Looper.getMainLooper());

    private TextView title;
    /** Voice: the words heard so far. Tap them to stop listening and fix them before sending. */
    private EditText words;
    private EditText input;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri data = getIntent().getData();
        if (data != null) {
            String m = data.getQueryParameter("mode");
            if ("voice".equals(m) || "photo".equals(m) || "text".equals(m)) mode = m;
            String w = data.getQueryParameter("w");
            if (w != null && WIDGETS.contains(w)) widget = w;
            String l = data.getQueryParameter("lang");
            if (l != null && l.matches("[a-z]{2}-[A-Z]{2}")) lang = l;
            try { widgetId = Integer.parseInt(data.getQueryParameter("id")); } catch (Exception ignored) { }
        }
        if (saved != null && saved.getString("photo") != null) photo = new File(saved.getString("photo"));

        if (mode.equals("photo")) {
            if (saved == null) startPhoto();
            return;
        }
        buildSheet();
        if (mode.equals("voice")) {
            if (has(Manifest.permission.RECORD_AUDIO)) startListening();
            else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, ASK_MIC);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (photo != null) out.putString("photo", photo.getAbsolutePath());
    }

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == ASK_MIC) {
            if (ok) startListening();
            else { startEditing(); title.setText("No microphone access. Type it instead, or allow the mic in Settings."); }
        } else if (code == ASK_CAMERA) {
            if (ok) startPhoto(); else finish();
        }
    }

    // ---------- photo ----------
    private void startPhoto() {
        // The app asks for CAMERA, so Android requires it to be granted before the camera app can be used.
        if (!has(Manifest.permission.CAMERA)) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, ASK_CAMERA);
            return;
        }
        try {
            File dir = new File(getCacheDir(), "quick");
            dir.mkdirs();
            photo = new File(dir, "photo-" + System.currentTimeMillis() + ".jpg");
            Uri out = FileProvider.getUriForFile(this, getPackageName() + ".quickcapture", photo);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camera.putExtra(MediaStore.EXTRA_OUTPUT, out);
            camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(camera, TAKE_PHOTO);
        } catch (Exception e) {
            finish();
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != TAKE_PHOTO) return;
        if (result == RESULT_OK && photo != null && photo.length() > 0) {
            deliver("photo", null, Uri.fromFile(photo).toString());
        } else {
            if (photo != null) photo.delete();
            finish();
        }
    }

    // ---------- the sheet ----------
    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private GradientDrawable rounded(int color, float radius, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        if (stroke != 0) d.setStroke(dp(1), stroke);
        return d;
    }

    private TextView button(String label, boolean primary, View.OnClickListener click) {
        TextView b = new TextView(this);
        b.setText(label);
        b.setTextSize(15);
        b.setGravity(Gravity.CENTER);
        b.setTextColor(primary ? BG : INK);
        b.setBackground(rounded(primary ? ACTION : SURFACE, 12, primary ? 0 : LINE));
        b.setPadding(dp(18), dp(10), dp(18), dp(10));
        b.setOnClickListener(click);
        return b;
    }

    private void buildSheet() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0x99000000);
        root.setOnClickListener(v -> cancel());

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(rounded(SURFACE, 20, LINE));
        card.setPadding(dp(20), dp(18), dp(20), dp(16));
        card.setClickable(true); // taps on the card don't cancel
        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        cardLp.setMargins(dp(12), 0, dp(12), dp(24));
        root.addView(card, cardLp);

        title = new TextView(this);
        title.setTextSize(13);
        title.setTextColor(MUTED);
        card.addView(title);

        if (mode.equals("voice")) {
            title.setText("Starting the mic…");
            words = new EditText(this);
            words.setTextSize(19);
            words.setTextColor(INK);
            words.setMinHeight(dp(64));
            words.setPadding(0, dp(10), 0, dp(14));
            words.setBackground(null);
            words.setHint("Say it in English, Hindi or both");
            words.setHintTextColor(MUTED);
            words.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            words.setMaxLines(8);
            // Touching the words stops the mic and opens the keyboard to fix them (Google mishears names).
            words.setOnTouchListener((v, e) -> {
                if (e.getAction() == android.view.MotionEvent.ACTION_DOWN) startEditing();
                return false;
            });
            card.addView(words);
            TextView hint = new TextView(this);
            hint.setText("Tap the words to edit them");
            hint.setTextSize(12);
            hint.setTextColor(MUTED);
            hint.setPadding(0, 0, 0, dp(10));
            card.addView(hint);
            // Hold focus on the card so the keyboard stays down until the words are tapped.
            card.setFocusableInTouchMode(true);
            card.requestFocus();
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        } else {
            title.setText("Tell Magnus");
            input = new EditText(this);
            input.setTextSize(18);
            input.setTextColor(INK);
            input.setHintTextColor(MUTED);
            input.setHint("Anything: a reminder, an idea, a thing to watch…");
            input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            input.setMaxLines(6);
            input.setBackground(rounded(BG, 12, LINE));
            input.setPadding(dp(12), dp(10), dp(12), dp(10));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, dp(10), 0, dp(14));
            card.addView(input, lp);
        }

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.END);
        row.addView(button("Cancel", false, v -> cancel()));
        View gap = new View(this);
        row.addView(gap, new LinearLayout.LayoutParams(dp(10), 1));
        row.addView(button("Send", true, v -> send()));
        card.addView(row);

        // Android 15 draws edge to edge and no longer shrinks the window for the keyboard: lift the card
        // above the keyboard and the navigation bar ourselves.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int bottom = Build.VERSION.SDK_INT >= 30
                ? insets.getInsets(WindowInsets.Type.ime() | WindowInsets.Type.systemBars()).bottom
                : insets.getSystemWindowInsetBottom();
            v.setPadding(0, 0, 0, bottom);
            return insets;
        });
        setContentView(root);
        if (input != null) {
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
            input.requestFocus();
            main.postDelayed(() -> {
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT);
            }, 150);
        }
    }

    private void cancel() {
        sending = false;
        stopRecognizer();
        finish();
    }

    private void send() {
        if (input != null) {
            String text = input.getText().toString().trim();
            if (text.isEmpty()) { cancel(); return; }
            deliver("text", text, null);
            return;
        }
        if (editing) { sendVoice(); return; }
        // Voice: stop, let the recognizer hand over the last words, then send. Don't wait more than 1.5 s.
        if (sending) return;
        sending = true;
        title.setText("Sending…");
        if (listening && recognizer != null) {
            recognizer.stopListening();
            main.postDelayed(this::sendVoice, 1500);
        } else {
            sendVoice();
        }
    }

    private void sendVoice() {
        if (delivered) return;
        String text = editing ? words.getText().toString().trim() : said();
        stopRecognizer();
        if (text.isEmpty()) { finish(); return; }
        deliver("voice", text, null);
    }

    private String said() {
        String p = partial.trim();
        return (finals.toString().trim() + (p.isEmpty() ? "" : " " + p)).trim();
    }

    // ---------- voice ----------
    private void startListening() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            startEditing();
            title.setText("Speech recognition isn't available on this phone. Type it instead.");
            return;
        }
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(listener);
            startedAt = System.currentTimeMillis();
        }
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        // Same as the in-app mic: don't star out Hindi words, and allow a pause before it stops.
        i.putExtra("android.speech.extra.MASK_OFFENSIVE_WORDS", false);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 4000L);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 4000L);
        if (Build.VERSION.SDK_INT >= 33) i.putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY);
        listening = true;
        recognizer.startListening(i);
    }

    /** Stop listening and let the words be fixed by hand. Send sends what's in the box. */
    private void startEditing() {
        if (editing || sending) return;
        editing = true;
        commitPartial();
        stopRecognizer();
        String text = said();
        words.setText(text);
        words.setSelection(text.length());
        title.setText("Fix the words, then tap Send");
        title.setTextColor(MUTED);
        words.requestFocus();
        main.postDelayed(() -> {
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(words, InputMethodManager.SHOW_IMPLICIT);
        }, 100);
    }

    /** Android stops listening after a pause. Until Send or Cancel, start again and keep the words. */
    private void keepListening() {
        listening = false;
        if (sending) { sendVoice(); return; }
        if (isFinishing() || System.currentTimeMillis() - startedAt > MAX_LISTEN_MS) {
            title.setText("Tap Send, or Cancel");
            return;
        }
        main.postDelayed(() -> { if (!sending && !editing && !isFinishing()) startListening(); }, 150);
    }

    private void commitPartial() {
        String p = partial.trim();
        if (!p.isEmpty()) finals.append(finals.length() > 0 ? " " : "").append(p);
        partial = "";
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) {
            if (sending || editing) return;
            title.setText("● Listening… tap Send when you're done");
            title.setTextColor(LIVE);
        }
        @Override public void onBeginningOfSpeech() { }
        @Override public void onRmsChanged(float rmsdB) { }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEndOfSpeech() { }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override public void onPartialResults(Bundle b) {
            if (editing) return;
            ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (r != null && !r.isEmpty() && !r.get(0).trim().isEmpty()) partial = r.get(0);
            words.setText(said());
        }

        @Override public void onResults(Bundle b) {
            if (editing) return;
            ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            // Google sometimes sends an empty final for words it already showed as partial: keep the partial.
            if (r != null && !r.isEmpty() && !r.get(0).trim().isEmpty()) partial = r.get(0);
            commitPartial();
            words.setText(said());
            keepListening();
        }

        @Override public void onError(int error) {
            if (editing) return;
            commitPartial();
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                listening = false;
                title.setText("LifeOS needs the microphone. Allow it in Settings, or type instead.");
                return;
            }
            if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                || error == SpeechRecognizer.ERROR_SERVER) {
                listening = false;
                if (sending) { sendVoice(); return; }
                title.setText("No connection for speech. Tap Send to keep what's here, or Cancel.");
                return;
            }
            // No match, silence, busy: listen again.
            keepListening();
        }
    };

    private void stopRecognizer() {
        listening = false;
        if (recognizer != null) {
            try { recognizer.cancel(); recognizer.destroy(); } catch (Exception ignored) { }
            recognizer = null;
        }
    }

    // ---------- hand it to the widget ----------
    private void deliver(String kind, String text, String imageUri) {
        if (delivered) return;
        delivered = true;
        Bundle data = new Bundle();
        data.putString("kind", kind);
        if (text != null) data.putString("text", text);
        if (imageUri != null) data.putString("imageUri", imageUri);
        Intent i = new Intent(getPackageName() + ".WIDGET_CLICK");
        i.setComponent(new ComponentName(this, getPackageName() + ".widget." + widget));
        i.putExtra("widgetId", widgetId);
        i.putExtra("clickAction", "QUICK_CAPTURE");
        i.putExtra("clickActionData", data);
        sendBroadcast(i);
        finish();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        stopRecognizer();
        super.onDestroy();
    }

    @Override
    public void finish() {
        super.finish();
        overridePendingTransition(0, 0);
    }
}
