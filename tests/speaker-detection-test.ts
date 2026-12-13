/**
 * Desktop speaker detection: the JSON from scripts/diarize_speakers.py is
 * parsed defensively and labels words with more than one speaker.
 *
 * Fixture: real script output for sherpa-onnx's "0-four-speakers-zh.wav"
 * (57 s, four speakers), pyannote segmentation 3.0.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { labelSpeakers, parseSpeakerWindows } from "../lib/transcription/speakers";

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, "fixtures", "speaker_windows_four_speakers.json"), "utf8")
);

const windows = parseSpeakerWindows(fixture);
assert.equal(windows.length, 3, "three 30 s windows for 57 s of audio");
assert.ok(windows.every((w) => w.segments.length > 0));

// One word every 0.5 s across the clip, all on speaker 0 like faster-whisper.
const words = Array.from({ length: 112 }, (_, i) => ({
  start: i * 0.5,
  end: i * 0.5 + 0.4,
  speaker: 0,
}));
const count = labelSpeakers(words, windows);
assert.ok(count >= 2, `expected several speakers, got ${count}`);
assert.equal(words[0].speaker, 0, "first speaker is numbered 0");
assert.ok(words.every((w) => Number.isInteger(w.speaker) && w.speaker >= 0));

// Words that start before 7 s and words at 8-9.5 s are different people in the fixture.
const early = words.find((w) => w.start === 1)!.speaker;
const later = words.find((w) => w.start === 9)!.speaker;
assert.notEqual(early, later, "speaker change around 7 s is detected");

// Malformed input never throws and yields nothing usable.
assert.deepEqual(parseSpeakerWindows(null), []);
assert.deepEqual(parseSpeakerWindows({ windows: "x" }), []);
const cleaned = parseSpeakerWindows({
  windows: [
    {
      offsetS: 0,
      durationS: 10,
      segments: [{ id: 1, start: 2, end: 1 }, { id: "a" }, { id: 2, start: 0, end: 1 }],
    },
  ],
});
assert.equal(cleaned[0].segments.length, 1);

// No speech segments: everyone stays on speaker 0.
const silent = [{ start: 0, end: 1, speaker: 3 }];
labelSpeakers(silent, [
  { offsetS: 0, durationS: 5, segments: [{ id: 0, start: 0, end: 5, confidence: 1 }] },
]);
assert.equal(silent[0].speaker, 0);

console.log("speaker detection tests passed");
