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
import { stitchDiarizationWindows } from "../lib/diarize";
import {
  labelSpeakers,
  parseSpeakerOutput,
  parseSpeakerWindows,
} from "../lib/transcription/speakers";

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
const count = labelSpeakers(words, stitchDiarizationWindows(windows));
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
labelSpeakers(
  silent,
  parseSpeakerOutput({
    windows: [{ offsetS: 0, durationS: 5, segments: [{ id: 0, start: 0, end: 5, confidence: 1 }] }],
  })
);
assert.equal(silent[0].speaker, 0);

// Clustered output (pyannote + WeSpeaker fingerprints, current script).
const fixtureJson = (name: string) =>
  JSON.parse(readFileSync(path.join(__dirname, "fixtures", name), "utf8"));
const wordsOver = (seconds: number) =>
  Array.from({ length: Math.floor(seconds / 0.25) }, (_, i) => ({
    start: i * 0.25,
    end: i * 0.25 + 0.2,
    speaker: 0,
  }));

// Same 57 s clip: exactly four people.
const four = wordsOver(57);
assert.equal(
  labelSpeakers(four, parseSpeakerOutput(fixtureJson("speaker_clustered_four_speakers.json"))),
  4
);

// Two people from that clip, alternating, each silent for 10+ s at a time
// (the case that used to come out as three speakers).
const twoSegs = parseSpeakerOutput(fixtureJson("speaker_clustered_two_speakers.json"));
const two = wordsOver(42);
assert.equal(labelSpeakers(two, twoSegs), 2, "two people stay two speakers");
const at = (t: number) => two.find((w) => Math.abs(w.start - t) < 1e-9)!.speaker;
assert.equal(at(1), at(18.5), "speaker A at 1 s and 18.5 s is the same person");
assert.equal(at(1), at(40), "speaker A at the end is the same person");
assert.equal(at(8), at(30), "speaker B is the same person throughout");
assert.notEqual(at(1), at(8));

assert.deepEqual(parseSpeakerOutput({ clustered: true, segments: "x" }), []);

console.log("speaker detection tests passed");
