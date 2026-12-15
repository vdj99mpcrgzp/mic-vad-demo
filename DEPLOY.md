# Phone deployment — constant-on dictation (GitHub Pages)

## Live deployment

Repo: https://github.com/vdj99mpcrgzp/mic-vad-demo (public, Pages from `main`, HTTPS enforced)

| Mode | URL | Send trigger | Recording |
|---|---|---|---|
| Keyword | https://vdj99mpcrgzp.github.io/mic-vad-demo/ | trailing keyword (final, or 2 stable interims), keyword stripped | stays on (`keepRecording: true`) |
| Final-segment | https://vdj99mpcrgzp.github.io/mic-vad-demo/final.html | every recognizer final segment, sent immediately | stays on (`continuous`, 300ms onend restart) |
| Silence-VAD | https://vdj99mpcrgzp.github.io/mic-vad-demo/vad.html | ~1.2s quiet after speech flushes accumulated chunk | stays on (mic stream + recognizer untouched by sends) |

All three: tap once → constantly on → segments keep sending while talking →
only manual **End session** turns it off (fatal recognition errors stop
recognition only, except in VAD mode where the level meter continues).
Shared `keyword-segments-queue` localStorage fallback on every page.

Android app (native, no WebView): https://vdj99mpcrgzp.github.io/mic-vad-demo/ConstantMic.apk
(16,787 bytes, debug-signed, built from `android/` with JDK + Android SDK
build-tools, no Gradle). On the phone: download it in Chrome, allow
"install via this browser" if prompted, install, open **Constant Mic**,
pick a mode, tap Start once. Uses Android `SpeechRecognizer` directly
(partials/finals, restart loop while session is on, manual End only off);
optional Bridge URL field POSTs segments to `<bridge>/api/send`.

Bridge delivery is OPTIONAL: with no Bridge URL set, segments are saved to
the phone's localStorage queue. With a Bridge URL, segments POST to
`<bridge>/api/send`; non-2xx responses and network failures also queue
locally (no segment loss). Note: an HTTPS Pages origin fetching a plain
`http://` LAN bridge is mixed-content/private-network blocked by Chrome —
a bridge must be HTTPS (or same-origin/localhost) to receive from Pages.
The previously verified OpenCode endpoint for a future bridge remains
`POST /session/:id/prompt_async` (`parts:[{type:"text",text}]`, 2.5.1).

## Verification evidence

- Node tests actually executed (WSL, Node v24.24.0):
  `node --test keyword-stop.test.mjs vad.test.mjs` → **20/20 pass**
  (13 keyword-stop incl. late-final dedupe cases + 7 vad).
  Raw output (abridged durations):
  ```
  ✔ user example: trailing keyword sends speech so far, keyword removed
  ✔ recording/sending continues: next speech is a fresh segment
  ✔ mid-sentence keyword does not trigger (trailing only)
  ✔ guarded keyword does not trigger: don't send it
  ✔ unsent final segments accumulate until the keyword
  ✔ interim keyword needs stability (2 hits), final triggers at once
  ✔ interim revised away from keyword cancels the pending trigger
  ✔ appendDelta mode (provider token deltas), hits=1
  ✔ flush() returns unsent remainder with trailing keyword stripped
  ✔ stripKeyword preserves casing of what remains
  ✔ late final duplicating an interim-triggered send is suppressed
  ✔ suffix final duplicating the sent segment is suppressed
  ✔ identical segment earns a send again after the dedupe window
  ✔ rms helpers
  ✔ silence only: never starts, never ends an utterance
  ✔ short spike (cough/pop) is rejected
  ✔ speak, then go quiet 1.2s => exactly one utterance-end
  ✔ pause shorter than silence window does not cut the utterance
  ✔ adaptive noise floor: fan noise is not speech, louder voice is
  ✔ max-duration cap ends even over continuous loud noise
  ℹ tests 20 · pass 20 · fail 0
  ```
- Dedupe: a recognizer late final repeating a segment already sent via
  stable interim (keyword mode, 5s window) or silence flush (VAD mode,
  10s window) is suppressed instead of double-sent; legitimate repeats
  after the window still send.
- GitHub Pages: enabled via API (`build_type=legacy`, branch `main`,
  path `/`), status `built`, `https_enforced: true`.
- Live URL verification (curl, after pushes `02bc3ca`/`0994a97`):
  root `HTTP 200` title "Constant-on keyword dictation";
  `/final.html` `HTTP 200` title "Constant-on — send every final segment";
  `/vad.html` `HTTP 200` title
  "Constant-on — silence-VAD sends accumulated chunk";
  `/keyword-stop.js` and `/vad.js` HTTP 200.
  (One transient root `HTTP 000` during a Pages rebuild was re-checked
  and returned 200 with the correct title.)
- Phone tap-once acceptance (real Chrome, mic permission, segments while
  talking, keyword stripped, End-only off): **user field test remains** —
  not claimed as done until reported from the phone. VAD page dual-mic
  (getUserMedia level meter + SpeechRecognition) outcome on the target
  phone is part of that field test; keyword/final pages are the fallback.

## Behaviour (all modes)

- One tap turns the session on; it stays on constantly (no silence auto-stop
  as a session terminator; in VAD mode silence only flushes a chunk).
- Recording/recognition never stops for a send; following speech is the
  next segment. Manual End flushes any unsent remainder (keyword stripped
  if trailing in keyword mode).
- One source of truth for sent text per mode (live transcript), never both
  live + batch — no double-sends. See `README.md`.

## Dependencies / risks (explicit)

- HTTPS secure context required for mic (GitHub Pages satisfies this;
  plain-HTTP LAN does not — `ERR_CLEARTEXT_NOT_PERMITTED`).
- Real Chrome/Edge/Safari required for `SpeechRecognition`; unavailable in
  Firefox and most embedded WebViews/Electron.
- Foreground-only capture: locking the phone or switching apps suspends
  mic/recognition in a browser tab. WakeLock is best-effort.
- Recognition `onend` restarts after 300ms while session is on, except
  fatal errors (`not-allowed`, `service-not-allowed`, `audio-capture`,
  `language-not-supported`) which stop recognition (VAD meter continues
  in VAD mode).
- `vad.html` runs getUserMedia + SpeechRecognition simultaneously; some
  phones/browsers allow only one mic owner — fallback is keyword/final mode.
- Optional bridge: HTTPS origin + HTTP bridge = mixed-content block;
  segments safely queue in localStorage instead of being lost.

## Original saved plan (verbatim, superseded by Pages deployment above)

> I add a small Python bridge server (serves the page + forwards keyword segments into your OpenCode server session via its HTTP API — POST /session/:id/prompt_async, which I verified exists in your 2.5.1 build).
> Serve it over HTTPS — or via adb reverse to http://127.0.0.1:… on the phone, which counts as a secure origin so the mic works without certificates — once you authorize the adb prompt.
> Open it in phone Chrome (not the app WebView — SpeechRecognition needs real Chrome), tap once, it stays constantly on, keyword sends each chunk.

The bridge/adb route remains a valid future option for delivering segments
into a local OpenCode session; it is no longer the deployment path for the
phone pages themselves.
