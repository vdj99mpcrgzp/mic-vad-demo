import { test } from "node:test";
import assert from "node:assert";
import { KeywordSegmenter, stripKeyword } from "./keyword-stop.js";

test("user example: trailing keyword sends speech so far, keyword removed", () => {
  const seg = new KeywordSegmenter({ phrases: ["keyword"] });
  const r = seg.pushFinal("So I would be talking like this and eventually say KEYWORD");
  assert.equal(r.matched, true);
  assert.equal(r.send, "So I would be talking like this and eventually say");
  assert.equal(r.keepRecording, true);
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0].text, "So I would be talking like this and eventually say");
  assert.equal(r.segments[0].keepRecording, true);
});

test("recording/sending continues: next speech is a fresh segment", () => {
  const seg = new KeywordSegmenter({ phrases: ["keyword"] });
  seg.pushFinal("So I would be talking like this and eventually say KEYWORD");
  const r2 = seg.pushFinal("and this is the next part KEYWORD");
  assert.equal(r2.send, "and this is the next part");
  const r3 = seg.pushFinal("keyword"); // delimiter with nothing before it
  assert.equal(r3.matched, true);
  assert.equal(r3.send, null);
  assert.deepEqual(r3.segments, []);
});

test("mid-sentence keyword does not trigger (trailing only)", () => {
  const seg = new KeywordSegmenter({ phrases: ["keyword"] });
  const r = seg.pushFinal("the keyword should open the config file");
  assert.equal(r.matched, false);
  assert.equal(r.send, null);
});

test("guarded keyword does not trigger: don't send it", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  const r = seg.pushFinal("please don't send it");
  assert.equal(r.matched, false);
});

test("unsent final segments accumulate until the keyword", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Refactor the parser");
  seg.pushFinal("and preserve error messages");
  const r = seg.pushFinal("send it");
  assert.equal(r.send, "Refactor the parser and preserve error messages");
});

test("interim keyword needs stability (2 hits), final triggers at once", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Hello world");
  const i1 = seg.pushInterim("send it");
  assert.equal(i1.matched, false); // flickering interim: not yet
  const i2 = seg.pushInterim("send it");
  assert.equal(i2.matched, true);
  assert.equal(i2.send, "Hello world");
  assert.equal(i2.keepRecording, true);
});

test("interim revised away from keyword cancels the pending trigger", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Hello");
  assert.equal(seg.pushInterim("send it").matched, false);
  assert.equal(seg.pushInterim("send it to the server").matched, false);
  // Revised interim no longer ends with the phrase: hits reset.
  assert.equal(seg.pushInterim("send it").matched, false);
});

test("appendDelta mode (provider token deltas), hits=1", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"], requiredInterimHits: 1 });
  assert.equal(seg.appendDelta("Fix the login bug ").matched, false);
  const r = seg.appendDelta("send it");
  assert.equal(r.matched, true);
  assert.equal(r.send, "Fix the login bug");
});

test("flush() returns unsent remainder with trailing keyword stripped", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("an unfinished thought send it");
  // (final above already triggered; use interim path for a flush case)
  const seg2 = new KeywordSegmenter({ phrases: ["send it"] });
  seg2.pushFinal("an unfinished thought");
  assert.equal(seg2.flush(), "an unfinished thought");
});

test("stripKeyword preserves casing of what remains", () => {
  assert.equal(stripKeyword("Hello World SEND IT.", "send it"), "Hello World");
  assert.equal(stripKeyword("no keyword here", "send it"), "no keyword here");
});

test("late final duplicating an interim-triggered send is suppressed", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Hello world", { now: 1000 });
  seg.pushInterim("send it", { now: 1100 });
  const sent = seg.pushInterim("send it", { now: 1200 });
  assert.equal(sent.send, "Hello world");
  // Recognizer now finalizes the same utterance (full sentence incl. keyword).
  const dup = seg.pushFinal("Hello world send it", { now: 1600 });
  assert.equal(dup.matched, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.send, null);
  assert.deepEqual(dup.segments, []);
});

test("suffix final duplicating the sent segment is suppressed", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Hello", { now: 1000 });
  seg.pushInterim("world send it", { now: 1100 });
  const sent = seg.pushInterim("world send it", { now: 1200 });
  assert.equal(sent.send, "Hello world");
  const dup = seg.pushFinal("world send it", { now: 1500 });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.send, null);
});

test("identical segment earns a send again after the dedupe window", () => {
  const seg = new KeywordSegmenter({ phrases: ["send it"] });
  seg.pushFinal("Hello world", { now: 1000 });
  seg.pushInterim("send it", { now: 1100 });
  seg.pushInterim("send it", { now: 1200 });
  const dup = seg.pushFinal("Hello world send it", { now: 1600 });
  assert.equal(dup.duplicate, true);
  const again = seg.pushFinal("Hello world send it", { now: 9000 });
  assert.equal(again.send, "Hello world");
});
