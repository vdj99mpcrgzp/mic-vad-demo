// Self-contained voice-activity detector: speech vs silence from RMS level.
// No model, no cloud. Feed one RMS level per ~100ms frame (same cadence the
// OpenCode desktop bundle already uses for its level meter: AnalyserNode
// fftSize=256, mic speech threshold ~0.015).
//
// The first `calibrationFrames` frames (default 3 x 100ms) estimate the room
// noise floor; in practice the tap -> analyser-start latency covers this.
// After a max-duration cut, the detector must see quiet once before it can
// start a new utterance, so constant noise yields exactly one end event.
//
// Usage:
//   const vad = new VoiceActivityDetector();
//   for (const event of vad.feed(rmsLevel, performance.now())) {
//     if (event.type === "utterance-end") stopRecordingAndSend(); // auto-stop
//   }

export function rmsFromFloat32(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i];
  return Math.sqrt(sum / Math.max(1, values.length));
}

export function rmsFromByteTimeDomain(values) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const centred = (values[i] - 128) / 128;
    sum += centred * centred;
  }
  return Math.sqrt(sum / Math.max(1, values.length));
}

export class VoiceActivityDetector {
  constructor({
    silenceMs = 1200, // quiet this long after speech => utterance ended
    minSpeechMs = 250, // speech must sustain this long (rejects coughs/pops)
    maxUtteranceMs = 60000, // hard cap so constant noise cannot record forever
    floorThreshold = 0.012, // absolute RMS floor in a quiet room
    noiseMultiplier = 3, // threshold = max(floor, noiseFloor * this)
    frameMs = 100, // assumed interval for the first frame / accumulated pending
    calibrationFrames = 3, // initial frames used only to estimate room noise
  } = {}) {
    this.silenceMs = silenceMs;
    this.minSpeechMs = minSpeechMs;
    this.maxUtteranceMs = maxUtteranceMs;
    this.floorThreshold = floorThreshold;
    this.noiseMultiplier = noiseMultiplier;
    this.frameMs = frameMs;
    this.calibrationFrames = calibrationFrames;
    this.reset();
  }

  reset() {
    this.noiseFloor = null;
    this.calibrationSeen = 0;
    this.lastFeedAt = null;
    this.pendingSpeechMs = 0;
    this.speaking = false;
    this.blockedUntilQuiet = false;
    this.utteranceStart = null;
    this.lastSpeechAt = null;
  }

  get state() {
    return this.speaking ? "speaking" : "listening";
  }

  get threshold() {
    if (this.noiseFloor === null) return this.floorThreshold;
    return Math.max(this.floorThreshold, this.noiseFloor * this.noiseMultiplier);
  }

  // level: RMS 0..1 for this frame. now: milliseconds (performance.now()).
  // Returns events: {type:"speech-start"|"utterance-end", at, start?, end?, reason?}
  feed(level, now = Date.now()) {
    const events = [];
    if (!Number.isFinite(level) || !Number.isFinite(now)) return events;
    const dt = this.lastFeedAt === null ? this.frameMs : Math.max(0, now - this.lastFeedAt);
    this.lastFeedAt = now;

    if (this.calibrationSeen < this.calibrationFrames) {
      this.calibrationSeen += 1;
      this.noiseFloor =
        this.noiseFloor === null
          ? level
          : this.noiseFloor + (level - this.noiseFloor) / this.calibrationSeen;
      return events;
    }

    const isLoud = level > this.threshold;

    if (this.blockedUntilQuiet) {
      if (!isLoud) {
        this.blockedUntilQuiet = false;
        // fall through: this quiet frame also feeds noise adaptation below
      } else {
        return events;
      }
    }

    if (!isLoud && !this.speaking) {
      // Adapt to room noise only while nobody is speaking.
      this.noiseFloor =
        this.noiseFloor === null ? level : this.noiseFloor * 0.95 + level * 0.05;
    }

    if (isLoud) {
      this.pendingSpeechMs += dt;
      this.lastSpeechAt = now;
      if (!this.speaking && this.pendingSpeechMs >= this.minSpeechMs) {
        this.speaking = true;
        this.utteranceStart = now - this.pendingSpeechMs;
        events.push({ type: "speech-start", at: now, start: this.utteranceStart });
      }
    } else {
      this.pendingSpeechMs = 0;
    }

    if (this.speaking) {
      const quietFor = now - this.lastSpeechAt;
      const spokenFor = now - this.utteranceStart;
      if (quietFor >= this.silenceMs) {
        events.push({
          type: "utterance-end",
          at: now,
          start: this.utteranceStart,
          end: this.lastSpeechAt,
          reason: "silence",
        });
        this.finishUtterance();
      } else if (spokenFor >= this.maxUtteranceMs) {
        events.push({
          type: "utterance-end",
          at: now,
          start: this.utteranceStart,
          end: now,
          reason: "max-duration",
        });
        this.finishUtterance();
        this.blockedUntilQuiet = true;
      }
    }

    return events;
  }

  finishUtterance() {
    this.speaking = false;
    this.utteranceStart = null;
    this.lastSpeechAt = null;
    this.pendingSpeechMs = 0;
  }
}
