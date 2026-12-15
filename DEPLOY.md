# Phone deployment plan — constant-on keyword dictation

Saved from project discussion. This is the agreed deployment route for getting
the constant-on keyword segmenter running on the phone.

## The plan (verbatim)

> I add a small Python bridge server (serves the page + forwards keyword segments into your OpenCode server session via its HTTP API — POST /session/:id/prompt_async, which I verified exists in your 2.5.1 build).
> Serve it over HTTPS — or via adb reverse to http://127.0.0.1:… on the phone, which counts as a secure origin so the mic works without certificates — once you authorize the adb prompt.
> Open it in phone Chrome (not the app WebView — SpeechRecognition needs real Chrome), tap once, it stays constantly on, keyword sends each chunk.

## Behaviour being deployed

- One tap turns the session on; it stays on constantly (no silence auto-stop).
- Speech accumulates as a segment. The keyword, as trailing words, sends
  everything before it (keyword removed) to the model.
- Recording never stops for a send; following speech is the next segment.
- Manual stop ends the session and flushes any unsent remainder.
- One source of truth for sent text (live transcript OR batch segments),
  never both — no double-sends. See `README.md`.

## Status / checklist

- [x] Keyword segmenter + silence detector implemented and tested
      (`keyword-stop.js`, `vad.js`, 17/17 Node tests pass)
- [x] OpenCode send endpoint verified in the installed 2.5.1 build:
      `POST /session/:id/prompt_async` (async sibling of
      `POST /session/:id/message`, body `parts: [{type:"text", text}]`)
- [ ] Python bridge server (`server.py`): serves the phone page and
      forwards each keyword segment to
      `POST /session/:id/prompt_async` on the local OpenCode server
- [ ] Phone page: constant-on session in Chrome, SpeechRecognition
      continuous/interim+final feeding `KeywordSegmenter`, keyword sends
      via bridge, recording untouched by sends
- [ ] Serve securely: HTTPS, or `adb reverse` to
      `http://127.0.0.1:<port>` on the phone (localhost = secure origin,
      mic works without certificates)
- [ ] User authorizes adb on the phone (device showed `unauthorized` at
      `192.168.1.122:5555` — tap Allow on the debugging prompt)
- [ ] Open in phone Chrome (not the app WebView), tap once, verify:
      talk → keyword → segment (minus keyword) reaches the model session,
      mic stays on, next chunk sends on the next keyword

## Known constraints

- Plain-HTTP LAN origins block the mic (`ERR_CLEARTEXT_NOT_PERMITTED`);
  HTTPS or localhost only.
- Browser/WebView mic capture is foreground-only: locking the phone or
  switching apps suspends capture. Constant-on applies while the page/app
  is in front.
- `SpeechRecognition` requires real Chrome/Edge/Safari; unavailable in
  Firefox and most embedded WebViews/Electron.
