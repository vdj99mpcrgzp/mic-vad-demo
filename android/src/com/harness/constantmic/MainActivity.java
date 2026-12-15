package com.harness.constantmic;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Constant-on dictation: tap Start once, the recognizer stays on
 * (restarting itself after every utterance/error), and segments keep
 * being sent while the user talks. Only End turns the session off.
 *
 * Modes (send trigger only — capture never stops for a send):
 *  0 Keyword      trailing keyword (final, or 2 stable partials) sends
 *                 the accumulated segment with the keyword stripped.
 *  1 Final        every recognizer final sends immediately.
 *  2 Pause flush  recognizer endpoint (pause) sends everything
 *                 accumulated since the last send.
 */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 7;
    private static final String[] MODES = {
        "Keyword — send on trailing keyword",
        "Final — send every final segment",
        "Pause flush — send accumulated on pause"
    };

    private final Handler handler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean sessionOn = false;
    private boolean fatalError = false;

    private Spinner modeSpinner;
    private EditText keywordInput;
    private EditText bridgeInput;
    private TextView statusView;
    private TextView currentView;
    private TextView logView;
    private Button startButton;
    private Button endButton;

    private final List<String> committedFinals = new ArrayList<>();
    private String currentPartial = "";
    private int interimHits = 0;
    private String pendingPhrase = null;
    private String lastSentNormalized = null;
    private long lastSentAt = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(buildUi());
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            setStatus("OFF — no speech recognizer on this device");
            log("SpeechRecognizer unavailable on this device.");
        }
    }

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(24, 24, 24, 24);

        TextView title = new TextView(this);
        title.setText("Constant Mic — talk, chunks send themselves");
        title.setTextSize(20);
        root.addView(title);

        modeSpinner = new Spinner(this);
        modeSpinner.setAdapter(new ArrayAdapter<>(this,
                android.R.layout.simple_spinner_dropdown_item, MODES));
        root.addView(modeSpinner);

        keywordInput = new EditText(this);
        keywordInput.setText("send it");
        keywordInput.setSingleLine(true);
        root.addView(label("Keyword phrase (ends a chunk and sends it)"));
        root.addView(keywordInput);

        bridgeInput = new EditText(this);
        bridgeInput.setSingleLine(true);
        bridgeInput.setHint("Bridge URL optional, e.g. http://192.168.1.233:8765");
        root.addView(label("Bridge URL (forwards segments to OpenCode; empty = log only)"));
        root.addView(bridgeInput);

        LinearLayout buttons = new LinearLayout(this);
        startButton = new Button(this);
        startButton.setText("Start — constantly on");
        startButton.setOnClickListener(v -> startSession());
        endButton = new Button(this);
        endButton.setText("End session");
        endButton.setEnabled(false);
        endButton.setOnClickListener(v -> endSession());
        buttons.addView(startButton);
        buttons.addView(endButton);
        root.addView(buttons);

        statusView = new TextView(this);
        statusView.setText("OFF");
        statusView.setTextSize(18);
        root.addView(statusView);

        root.addView(label("Current unsent chunk"));
        currentView = new TextView(this);
        currentView.setMinHeight(120);
        root.addView(currentView);

        root.addView(label("Sent segments"));
        logView = new TextView(this);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(logView);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        scroll.setLayoutParams(lp);
        root.addView(scroll);
        return root;
    }

    private TextView label(String s) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setPadding(0, 16, 0, 4);
        return t;
    }

    private int mode() { return modeSpinner.getSelectedItemPosition(); }
    private String keyword() {
        String k = keywordInput.getText().toString().trim();
        return k.isEmpty() ? "send it" : k;
    }

    private void startSession() {
        if (sessionOn) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
            log("Microphone permission requested — tap Start again after allowing.");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            setStatus("OFF — no speech recognizer on this device");
            return;
        }
        sessionOn = true;
        fatalError = false;
        committedFinals.clear();
        currentPartial = "";
        interimHits = 0;
        pendingPhrase = null;
        lastSentNormalized = null;
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(listener);
        }
        startButton.setEnabled(false);
        endButton.setEnabled(true);
        setStatus("ON — constantly listening");
        log("session ON constantly (mode: " + MODES[mode()] + ")");
        startListening();
    }

    private void endSession() {
        if (!sessionOn) return;
        sessionOn = false;
        try { if (recognizer != null) recognizer.stopListening(); } catch (Exception ignored) {}
        String remainder = currentSegmentText();
        clearSegment();
        if (!remainder.isEmpty()) sendSegment(remainder, "manual-end flush");
        setStatus("OFF");
        startButton.setEnabled(true);
        endButton.setEnabled(false);
        log("session OFF (manual end)");
    }

    private void startListening() {
        if (!sessionOn || fatalError) return;
        try {
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toString());
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            recognizer.startListening(intent);
        } catch (Exception e) {
            log("startListening deferred: " + e.getMessage());
            handler.postDelayed(() -> startListening(), 300);
        }
    }

    private void scheduleRestart() {
        if (sessionOn && !fatalError) {
            handler.postDelayed(() -> startListening(), 300);
        }
    }

    private final RecognitionListener listener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) {
            setStatus("ON — constantly listening");
        }
        @Override public void onBeginningOfSpeech() {
            setStatus("ON — speaking…");
        }
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {
            setStatus("ON — listening…");
        }
        @Override public void onError(int error) {
            log("recognizer error " + error);
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS
                    || error == 12 /* ERROR_LANGUAGE_NOT_SUPPORTED (API 33+) */) {
                fatalError = true;
                setStatus("OFF — fatal recognizer error " + error);
                startButton.setEnabled(true);
                endButton.setEnabled(false);
                sessionOn = false;
                return;
            }
            // NO_MATCH / SPEECH_TIMEOUT / NETWORK etc.: keep session on.
            scheduleRestart();
        }
        @Override public void onResults(Bundle results) {
            ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String text = (matches == null || matches.isEmpty()) ? "" : matches.get(0).trim();
            currentPartial = "";
            if (!text.isEmpty()) handleFinal(text);
            showCurrent();
            scheduleRestart();
        }
        @Override public void onPartialResults(Bundle partialResults) {
            ArrayList<String> matches = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            currentPartial = (matches == null || matches.isEmpty()) ? "" : matches.get(0).trim();
            if (mode() == 0 && !currentPartial.isEmpty()) {
                handleInterim(currentPartial);
            }
            showCurrent();
        }
        @Override public void onEvent(int eventType, Bundle params) {}
    };

    private void handleFinal(String text) {
        if (mode() == 1) {
            // Final mode: send this segment immediately; keep listening.
            recordSent(text);
            sendSegment(text, "final-segment");
            return;
        }
        if (mode() == 0) {
            String joined = joinTexts(joinTexts(joinList(committedFinals), ""), text);
            String phrase = normalizeKeyword(keyword());
            if (endsWithPhrase(normalizeText(joined), phrase)
                    && !guardedBefore(normalizeText(joined), phrase)) {
                String seg = stripTrailingKeyword(joined, keyword());
                committedFinals.clear();
                emitSegment(seg, phrase, true);
                return;
            }
            committedFinals.add(text);
            return;
        }
        // Pause flush mode: accumulate finals; flush happens in handleFinal.
        committedFinals.add(text);
        flushAccumulated("pause-flush");
    }

    private void handleInterim(String partial) {
        String effective = joinTexts(joinList(committedFinals), partial);
        String normalized = normalizeText(effective);
        String phrase = normalizeKeyword(keyword());
        if (!endsWithPhrase(normalized, phrase) || guardedBefore(normalized, phrase)) {
            interimHits = 0;
            pendingPhrase = null;
            return;
        }
        if (phrase.equals(pendingPhrase)) interimHits++; else { pendingPhrase = phrase; interimHits = 1; }
        if (interimHits < 2) return;
        String seg = stripTrailingKeyword(effective, keyword());
        committedFinals.clear();
        currentPartial = "";
        emitSegment(seg, phrase, false);
    }

    private void flushAccumulated(String why) {
        String text = currentSegmentText();
        clearSegment();
        emitSegment(text, null, true, why);
    }

    private void emitSegment(String seg, String phrase, boolean isFinal) {
        emitSegment(seg, phrase, isFinal, "keyword");
    }

    private void emitSegment(String seg, String phrase, boolean isFinal, String why) {
        String norm = normalizeText(seg);
        if (norm.isEmpty()) {
            if (phrase != null) log("keyword heard with empty chunk — nothing sent");
            return;
        }
        // Late final repeating an interim-triggered send within 5s: suppress.
        if (lastSentNormalized != null && System.currentTimeMillis() - lastSentAt <= 5000
                && (norm.equals(lastSentNormalized)
                    || lastSentNormalized.endsWith(norm)
                    || norm.endsWith(lastSentNormalized))) {
            log("duplicate segment suppressed: " + seg);
            return;
        }
        recordSent(seg);
        sendSegment(seg.trim(), why);
    }

    private void recordSent(String seg) {
        lastSentNormalized = normalizeText(seg);
        lastSentAt = System.currentTimeMillis();
    }

    private String currentSegmentText() {
        return joinTexts(joinList(committedFinals), currentPartial).trim();
    }

    private void clearSegment() {
        committedFinals.clear();
        currentPartial = "";
        interimHits = 0;
        pendingPhrase = null;
    }

    private void showCurrent() {
        String t = currentSegmentText();
        currentView.setText(t.isEmpty() ? "(nothing yet)" : t);
    }

    private void sendSegment(String text, String why) {
        final String toSend = text.trim();
        if (toSend.isEmpty()) return;
        log("SEND (" + why + "): " + toSend);
        String bridge = bridgeInput.getText().toString().trim();
        if (bridge.isEmpty()) {
            log("  -> log only (no bridge URL set)");
            return;
        }
        final String url = bridge.replaceAll("/+$", "") + "/api/send";
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(5000);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                String body = "{\"text\":\"" + jsonEscape(toSend) + "\"}";
                OutputStream os = conn.getOutputStream();
                os.write(body.getBytes(StandardCharsets.UTF_8));
                os.close();
                int code = conn.getResponseCode();
                runOnUiThread(() -> log("  -> bridge " + code));
            } catch (Exception e) {
                runOnUiThread(() -> log("  -> bridge failed: " + e.getMessage()));
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    private static String jsonEscape(String s) {
        return s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r");
    }

    // ---------- text helpers (port of keyword-stop.js semantics) ----------

    static String normalizeText(String s) {
        return s.toLowerCase(Locale.ROOT)
                .replaceAll("[^\\p{L}\\p{N}'\\s]", " ")
                .replaceAll("\\s+", " ").trim();
    }

    static String normalizeKeyword(String s) { return normalizeText(s); }

    static boolean endsWithPhrase(String normalized, String phrase) {
        return normalized.equals(phrase) || normalized.endsWith(" " + phrase);
    }

    static boolean guardedBefore(String normalized, String phrase) {
        String before = normalized.substring(0, normalized.length() - phrase.length()).trim();
        if (before.isEmpty()) return false;
        String last = before.substring(before.lastIndexOf(' ') + 1);
        return last.equals("don't") || last.equals("dont") || last.equals("never")
                || last.equals("not") || last.equals("no");
    }

    static String stripTrailingKeyword(String original, String phraseRaw) {
        String phrase = normalizeKeyword(phraseRaw);
        String pat = "[\\s,;:.]*(?i:" + escapeRegexAvail(phrase.replace(" ", "\\s+")) + ")[.!?]*\\s*$";
        return original.replaceAll(pat, "").trim();
    }

    private static String escapeRegexAvail(String s) {
        // phrase is already normalized (letters/digits/spaces/apostrophes)
        return s.replace("\\s+", "\\s+");
    }

    static String joinTexts(String a, String b) {
        String left = a == null ? "" : a;
        String right = b == null ? "" : b;
        if (left.trim().isEmpty()) return right;
        if (right.trim().isEmpty()) return left;
        return left + " " + right;
    }

    static String joinList(List<String> parts) {
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            if (p == null || p.trim().isEmpty()) continue;
            if (sb.length() > 0) sb.append(" ");
            sb.append(p.trim());
        }
        return sb.toString();
    }

    // ---------- ui helpers ----------

    private void setStatus(String s) { statusView.setText(s); }

    private void log(String line) {
        logView.append(line + "\n");
    }

    @Override
    protected void onDestroy() {
        sessionOn = false;
        handler.removeCallbacksAndMessages(null);
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            try { recognizer.destroy(); } catch (Exception ignored) {}
            recognizer = null;
        }
        super.onDestroy();
    }
}
