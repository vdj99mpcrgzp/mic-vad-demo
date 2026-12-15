import { test } from "node:test";
import assert from "node:assert";
import { VoiceActivityDetector, rmsFromFloat32, rmsFromByteTimeDomain } from "./vad.js";

// Feed 100ms frames. `script` is a list of [level, frames].
function run(vad, script, startAt = 0) {
  const events = [];
  let t = startAt;
  for (const [level, frames] of script) {
    for (let i = 0; i < frames; i++) {
      events.push(...vad.feed(level, t));
      t += 100;
    }
  }
  return { events, endAt: t };
}

test("rms helpers", () => {
  assert.ok(Math.abs(rmsFromFloat32(new Float32Array([0.5, -0.5])) - 0.5) < 1e-9);
  assert.ok(Math.abs(rmsFromByteTimeDomain(new Uint8Array([192, 64])) - 0.5) < 1e-9);
});

test("silence only: never starts, never ends an utterance", () => {
  const vad = new VoiceActivityDetector();
  const { events } = run(vad, [[0.001, 50]]); // 5s of quiet
  assert.deepEqual(events, []);
  assert.equal(vad.state, "listening");
});

test("short spike (cough/pop) is rejected", () => {
  const vad = new VoiceActivityDetector();
  const { events } = run(vad, [[0.001, 5], [0.3, 1], [0.001, 30]]);
  assert.equal(events.filter((e) => e.type === "speech-start").length, 0);
});

test("speak, then go quiet 1.2s => exactly one utterance-end", () => {
  const vad = new VoiceActivityDetector();
  const { events } = run(vad, [
    [0.001, 3], // quiet
    [0.2, 6], // speaking 600ms
    [0.001, 20], // quiet 2s
  ]);
  assert.equal(events.filter((e) => e.type === "speech-start").length, 1);
  const ends = events.filter((e) => e.type === "utterance-end");
  assert.equal(ends.length, 1);
  assert.equal(ends[0].reason, "silence");
  assert.equal(vad.state, "listening");
});

test("pause shorter than silence window does not cut the utterance", () => {
  const vad = new VoiceActivityDetector();
  const { events } = run(vad, [
    [0.001, 3], // calibration frames (room tone)
    [0.2, 5], // speak
    [0.001, 5], // 500ms pause (< 1200ms)
    [0.2, 5], // resume
    [0.001, 20], // final quiet
  ]);
  assert.equal(events.filter((e) => e.type === "utterance-end").length, 1);
});

test("adaptive noise floor: fan noise is not speech, louder voice is", () => {
  const vad = new VoiceActivityDetector();
  // Establish a 0.04 RMS room-noise floor, then keep feeding it: no speech.
  const a = run(vad, [[0.04, 40]]);
  assert.equal(a.events.filter((e) => e.type === "speech-start").length, 0);
  assert.ok(vad.threshold > 0.04, `threshold ${vad.threshold} should exceed fan noise`);
  // A real voice well above the floor confirms, then ends on quiet.
  const b = run(vad, [[0.25, 6], [0.04, 20]], a.endAt);
  assert.equal(b.events.filter((e) => e.type === "speech-start").length, 1);
  assert.equal(b.events.filter((e) => e.type === "utterance-end").length, 1);
});

test("max-duration cap ends even over continuous loud noise", () => {
  const vad = new VoiceActivityDetector({ maxUtteranceMs: 2000 });
  const { events } = run(vad, [[0.001, 3], [0.3, 40]]); // calibration, then 4s loud
  const ends = events.filter((e) => e.type === "utterance-end");
  assert.equal(ends.length, 1);
  assert.equal(ends[0].reason, "max-duration");
});
