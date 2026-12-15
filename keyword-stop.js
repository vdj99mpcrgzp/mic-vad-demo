// Keyword send-segmenter for the existing dictation flow.
//
// Semantics (recording is never stopped by this module):
//   - The user keeps talking; transcript text accumulates as a segment.
//   - When the configured phrase appears as the trailing words, emit a
//     "send" event carrying the segment so far WITHOUT the keyword.
//   - The caller sends that text through its existing send path and keeps
//     recording. The segment buffer resets; following speech is a new segment.
//   - Keyword alone (empty segment) sends nothing.
//   - Trailing only (default): "send it to the server" does not trigger.
//   - Guarded: "don't send it" / "never send it" do not trigger.
//   - Interim text must end with the phrase on `requiredInterimHits`
//     consecutive updates (recognizer interims can flicker/revise). A final
//     segment ending with the phrase triggers immediately.
//
// Input adapters (use whichever your pipeline produces):
//   pushFinal(text)   — a final recognizer segment / provider utterance
//   pushInterim(text) — latest interim for the current segment (replaces prior)
//   appendDelta(text) — provider token deltas (append-only)
// Manual stop: flush() returns any unsent remainder (keyword stripped if it
// is trailing) so the existing manual-stop path can deliver it as before.

const GUARD_WORDS = new Set(["don't", "dont", "never", "not", "no"]);

export function normalizeTranscript(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function joinText(a, b) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  if (!left.trim()) return right;
  if (!right.trim()) return left;
  return /[\s.,;:!?]$/.test(left) ? `${left}${right}` : `${left} ${right}`;
}

// Remove a trailing occurrence of `phrase` from original-cased text.
export function stripKeyword(text, phrase) {
  const np = normalizeTranscript(phrase);
  if (!np) return String(text ?? "").trim();
  const pattern = new RegExp(
    `[\\s,;:.]*(?:${np.split(" ").map(escapeRegExp).join("\\s+")})[.!?]*\\s*$`,
    "i",
  );
  return String(text ?? "").replace(pattern, "").trim();
}

const NO_SEND = Object.freeze({
  matched: false,
  send: null,
  segments: [],
  keepRecording: true,
});

export class KeywordSegmenter {
  constructor({
    phrases = ["send it"],
    requireTrailing = true,
    requiredInterimHits = 2,
    dedupeWindowMs = 5000,
  } = {}) {
    const list = (Array.isArray(phrases) ? phrases : [phrases])
      .map(normalizeTranscript)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length); // longest phrase wins
    this.phrases = list.length ? list : ["send it"];
    this.requireTrailing = requireTrailing;
    this.requiredInterimHits = Math.max(1, requiredInterimHits);
    this.dedupeWindowMs = Math.max(0, dedupeWindowMs);
    this.reset();
  }

  reset() {
    this.clearBuffer();
    this.lastSentNormalized = null;
    this.lastSentAt = null;
  }

  clearBuffer() {
    this.buffer = ""; // committed, unsent original text
    this.interim = ""; // current interim segment (replaced on each update)
    this.interimHits = 0;
    this.pendingPhrase = null;
  }

  // True when `candidate` repeats the segment we just sent (the recognizer's
  // late final for an utterance already sent via stable interim), within the
  // dedupe window. Legitimate repeats after the window still send.
  isDuplicateOfLastSent(candidateNormalized, now) {
    if (!candidateNormalized || !this.lastSentNormalized || this.lastSentAt === null) {
      return false;
    }
    if (now - this.lastSentAt > this.dedupeWindowMs) return false;
    return (
      candidateNormalized === this.lastSentNormalized ||
      this.lastSentNormalized.endsWith(candidateNormalized) ||
      candidateNormalized.endsWith(this.lastSentNormalized)
    );
  }

  effectiveText() {
    return joinText(this.buffer, this.interim);
  }

  // Latest interim segment from the recognizer (not including prior finals).
  pushInterim(text, { now = Date.now() } = {}) {
    this.interim = String(text ?? "");
    return this.evaluate(false, now);
  }

  // A final recognizer segment. Appends to the unsent buffer, then checks.
  pushFinal(text, { now = Date.now() } = {}) {
    this.buffer = joinText(this.buffer, String(text ?? ""));
    this.interim = "";
    return this.evaluate(true, now);
  }

  // Append-only provider deltas (e.g. realtime input_transcript.delta).
  appendDelta(delta, { now = Date.now() } = {}) {
    this.buffer += String(delta ?? "");
    return this.evaluate(false, now);
  }

  // Manual-stop remainder: unsent text, trailing keyword stripped if present.
  flush() {
    let text = this.effectiveText();
    for (const phrase of this.phrases) {
      const stripped = stripKeyword(text, phrase);
      if (stripped !== text.trim()) {
        text = stripped;
        break;
      }
    }
    const trimmed = text.trim();
    if (trimmed) {
      this.lastSentNormalized = normalizeTranscript(trimmed);
      this.lastSentAt = Date.now();
    }
    this.clearBuffer();
    return trimmed;
  }

  evaluate(isFinal, now = Date.now()) {
    const effective = this.effectiveText();
    const normalized = normalizeTranscript(effective);
    if (!normalized) {
      this.interimHits = 0;
      this.pendingPhrase = null;
      return { ...NO_SEND };
    }

    for (const phrase of this.phrases) {
      const hit = this.requireTrailing
        ? normalized === phrase || normalized.endsWith(` ${phrase}`)
        : new RegExp(`(^| )${escapeRegExp(phrase)}( |$)`).test(normalized);
      if (!hit) continue;
      if (this.hasGuardBefore(normalized, phrase)) continue;

      if (!isFinal) {
        if (this.pendingPhrase === phrase) this.interimHits += 1;
        else {
          this.pendingPhrase = phrase;
          this.interimHits = 1;
        }
        if (this.interimHits < this.requiredInterimHits) {
          return { ...NO_SEND, pending: phrase };
        }
      }

      // Trigger: send segment-so-far without keyword; recording continues.
      const segmentOriginal = this.requireTrailing
        ? stripKeyword(effective, phrase)
        : effective.replace(new RegExp(escapeRegExp(phrase), "i"), "").trim();
      const segmentNormalized = normalizeTranscript(segmentOriginal);
      if (!segmentNormalized) {
        this.clearBuffer();
        return { ...NO_SEND, matched: true, phrase, emptySegment: true };
      }
      // Late final for an utterance already sent via stable interim (or a
      // repeated final): suppress within the dedupe window, keep recording.
      if (this.isDuplicateOfLastSent(segmentNormalized, now)) {
        this.clearBuffer();
        return { ...NO_SEND, matched: true, phrase, duplicate: true };
      }
      this.lastSentNormalized = segmentNormalized;
      this.lastSentAt = now;
      this.clearBuffer(); // next speech starts a fresh segment; mic untouched
      const segment = {
        text: segmentOriginal,
        phrase,
        final: isFinal,
        keepRecording: true,
      };
      return {
        matched: true,
        phrase,
        send: segmentOriginal,
        segments: [segment],
        keepRecording: true,
      };
    }

    this.interimHits = 0;
    this.pendingPhrase = null;
    return { ...NO_SEND };
  }

  hasGuardBefore(normalized, phrase) {
    let before;
    if (this.requireTrailing) {
      before = normalized.slice(0, normalized.length - phrase.length).trim();
    } else {
      const idx = normalized.indexOf(phrase);
      before = idx > 0 ? normalized.slice(0, idx).trim() : "";
    }
    if (!before) return false;
    return GUARD_WORDS.has(before.split(" ").pop());
  }
}
