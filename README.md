# Keyword-segmented dictation (keep recording on)

Goal: keep the existing OpenCode mic flow as-is, except the keyword acts as a
*send delimiter* instead of the stop button:

> "So I would be talking like this and eventually say KEYWORD"
> → model receives "So I would be talking like this and eventually say"
> → recording stays on; following speech becomes the next segment.

No silence auto-stop, no new model, no stop press required. Manual stop
still works exactly as before (`flush()` returns the unsent remainder,
trailing keyword stripped).

**Hard invariant: constantly on, and the keyword never stops recording.**
One tap turns the session on and it stays on — mic stream live,
recognizer/watcher live — until the user manually ends the session (or
the app is closed/backgrounded by the OS). No silence auto-stop, no
max-duration/session cap turning it off, and no stop/start of capture
between segments. A keyword only marks a segment boundary in the
transcript/audio buffer: send the segment so far (keyword removed),
reset the buffer, keep capturing into the next segment. Segment events
carry `keepRecording: true` — handlers must not call any stop path on them.

## Module: `keyword-stop.js`

`KeywordSegmenter({ phrases, requireTrailing = true, requiredInterimHits = 2 })`

| Input | Use when |
|---|---|
| `pushFinal(text)` | recognizer/provider emits final utterance segments |
| `pushInterim(text)` | latest interim segment (replaces previous interim) |
| `appendDelta(text)` | provider token deltas (`input_transcript.delta`) |
| `flush()` | manual stop — deliver whatever is unsent |

Every send event: `{ matched, send, segments: [{ text, phrase, keepRecording: true }], keepRecording: true }`.
On a send event, call the existing send/prompt path with `segment.text`.
**Do not stop the recorder/recognizer** — the segmenter has already reset
its buffer for the next segment. Keyword alone sends nothing. "Don't send it"
and mid-sentence keywords do not trigger.

Default phrase in the module is `"send it"` — set `phrases` to your word/phrase.

## Wiring by pipeline type — pick ONE source of truth for sent text

### A. Live transcript already exists (SpeechRecognition / realtime provider)
Feed finals/interims/deltas to the segmenter; send `segment.text` as it
arrives. Recording/recognition simply continue. (`continuous = true` for
SpeechRecognition so it does not end per utterance.)

### B. Batch only (MediaRecorder → transcribe on stop; text appears after stop)
There is no transcript to watch before stopping, so the keyword must be
heard from the *audio* by a live watcher on the same mic stream:
browser SpeechRecognition (best-effort, feature-detect), a local keyword
spotter (sherpa-onnx KWS / openWakeWord on AnalyserNode PCM), or sliding
local-Whisper partials on your server. The watcher only supplies the
*trigger + boundary*. Capture stays continuous the whole time: audio
frames/chunks keep flowing into the buffer and the keyword marks a
boundary offset in that stream. On trigger, snapshot the audio since the
last boundary → existing transcribe(snapshot) → `stripKeyword` → send,
and keep appending new frames to the next segment — the mic stream,
tracks, and recorder are never stopped or restarted for a send. (If a
blob-per-segment recorder is unavoidable, start the replacement recorder
on the same live tracks *before* stopping the old one, so capture has
zero gap; the mic indicator never flickers.)
Do **not** also send the watcher's live text — batch transcript is the
source of truth in this option (avoids duplicates).

### C. Live voice call (realtime provider)
`appendDelta()` the provider's `input_transcript.delta`s; on a send event,
dispatch the segment through the existing delegation/send path while the
call transport stays connected (no mute/end).

## Tests

`vad.test.mjs` (silence detector) + `keyword-stop.test.mjs` (segmenter):
20/20 pass (`node --test`, executed and recorded in DEPLOY.md). Covers the
user example verbatim, continuation segments, keyword-alone, mid-sentence
and negated keywords, interim stability/revision, delta mode,
flush-on-manual-stop, and late-final dedupe (interim-trigger and
silence-flush duplicates suppressed within the dedupe window).

Live deployment (all three modes, HTTP 200 verified):
https://vdj99mpcrgzp.github.io/mic-vad-demo/ ·
/final.html · /vad.html — see DEPLOY.md.

## Still required on the phone

Serve the app over HTTPS (or localhost): `getUserMedia` and mic permission
do not work on plain-HTTP LAN origins (`ERR_CLEARTEXT_NOT_PERMITTED`).
Browser-tab mic capture is foreground-only; lock/switch stops capture.
