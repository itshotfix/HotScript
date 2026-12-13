/**
 * Audio-aware silences, breaths and short fillers on synthetic audio:
 * voiced "speech" (harmonics), breath (quiet broadband noise) and room noise.
 *
 * Run: npx tsx tests/audio-gaps-test.ts
 */
import {
  buildAudioFrames,
  findAcousticFillerCandidates,
  findAudioSilenceRanges,
  speechExtent,
} from "../lib/audioGaps";
import { findSilenceRanges } from "../lib/silences";
import type { Word } from "../lib/types";

const SR = 16_000;
let failures = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log(`PASS: ${msg}`);
  else {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}

// Deterministic noise.
let seed = 7;
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff - 0.5;
};
const dbToAmp = (db: number) => Math.pow(10, db / 20);

type Kind = "silence" | "voice" | "breath";
function synth(parts: Array<[Kind, number]>): Float32Array {
  const total = parts.reduce((s, [, d]) => s + d, 0);
  const out = new Float32Array(Math.round(total * SR));
  let i = 0;
  for (const [kind, d] of parts) {
    const n = Math.round(d * SR);
    for (let k = 0; k < n; k++, i++) {
      const t = i / SR;
      const room = rand() * dbToAmp(-62) * 3.4;
      if (kind === "voice") {
        // 150 Hz voice with a few harmonics, ~-14 dBFS.
        const v =
          Math.sin(2 * Math.PI * 150 * t) +
          0.5 * Math.sin(2 * Math.PI * 300 * t) +
          0.3 * Math.sin(2 * Math.PI * 450 * t);
        out[i] = v * 0.18 + room;
      } else if (kind === "breath") {
        out[i] = rand() * dbToAmp(-34) * 3.4 + room;
      } else {
        out[i] = room;
      }
    }
  }
  return out;
}

const audio = synth([
  ["silence", 0.5],
  ["voice", 1.0], // word A 0.5–1.5 …
  ["breath", 0.5], // … but ASR stretched A to 2.0 over this breath
  ["silence", 0.3],
  ["voice", 1.0], // word B 2.3–3.3
  ["silence", 0.2],
  ["voice", 0.15], // an untranscribed "uh" 3.5–3.65
  ["silence", 0.25],
  ["voice", 1.0], // word C 3.9–4.9
  ["silence", 0.6],
]);
const duration = audio.length / SR;
const frames = buildAudioFrames(audio, SR);

const w = (id: number, text: string, start: number, end: number): Word => ({
  id,
  text,
  start,
  end,
  speaker: 0,
  deleted: false,
});
const words = [w(0, "आप", 0.5, 2.0), w(1, "video", 2.3, 3.3), w(2, "देखो", 3.9, 4.9)];

check(
  frames.silenceDb < -40 && frames.voiceDb > frames.silenceDb,
  `levels: silence < ${frames.silenceDb} dB, voice ≥ ${frames.voiceDb} dB`
);

// Digital silence (export padding) must not drag the noise floor down to
// -100 dB, or the room's noise would read as voice.
const padded = new Float32Array(audio.length + 3 * SR);
padded.set(audio, 3 * SR);
const pf = buildAudioFrames(padded, SR);
check(
  Math.abs(pf.silenceDb - frames.silenceDb) <= 2,
  `digital-silence padding leaves the floor alone (${pf.silenceDb} vs ${frames.silenceDb})`
);

const extentA = speechExtent(words[0], frames);
check(
  Math.abs(extentA.end - 1.5) < 0.05,
  `breath trimmed off the stretched word's end (${extentA.end.toFixed(2)})`
);
const extentB = speechExtent(words[1], frames);
check(extentB.start === 2.3 && extentB.end === 3.3, "a tight word keeps its timestamps");

const oldRanges = findSilenceRanges(words, duration);
const newRanges = findAudioSilenceRanges(words, duration, frames);
const covers = (rs: { start: number; end: number }[], a: number, b: number) =>
  rs.some((r) => r.start <= a && r.end >= b);
check(!covers(oldRanges, 1.6, 1.95), "timestamp-only silences miss the breath");
check(covers(newRanges, 1.6, 2.2), "audio-aware silences cut the breath and the pause after it");
check(
  !newRanges.some((r) => r.start < 3.65 && r.end > 3.5),
  "the untranscribed 'uh' is not cut as silence"
);
check(covers(newRanges, 4.96, 5.5), "trailing silence is cut");
check(!newRanges.some((r) => r.start < 1.5 && r.end > 0.55), "speech is never cut");

// A breath alone, between two words with tight timestamps, is cut too.
const breathOnly = synth([
  ["voice", 0.6],
  ["breath", 0.6],
  ["voice", 0.6],
]);
const bf = buildAudioFrames(breathOnly, SR);
const bw = [w(0, "एक", 0, 0.6), w(1, "दो", 1.2, 1.8)];
check(
  covers(findAudioSilenceRanges(bw, 1.8, bf), 0.7, 1.1),
  "a half-second breath between words is cut like a silence"
);

// A loud hiss ("s", "श") at a word's end is speech, not breath.
const sib = synth([
  ["silence", 0.3],
  ["voice", 0.6],
  ["silence", 0.6],
]);
for (let i = Math.round(0.9 * SR); i < Math.round(1.1 * SR); i++)
  sib[i] += rand() * dbToAmp(-22) * 3.4;
const sf = buildAudioFrames(sib, SR);
const sext = speechExtent(w(0, "बस", 0.3, 1.1), sf);
check(
  Math.abs(sext.end - 1.1) < 0.02,
  `a loud sibilant tail is not trimmed as breath (${sext.end.toFixed(2)})`
);

const fillers = findAcousticFillerCandidates(words, duration, frames);
check(
  fillers.length === 1 &&
    Math.abs(fillers[0].start - 3.5) < 0.03 &&
    Math.abs(fillers[0].end - 3.65) < 0.03,
  `150 ms 'uh' flagged as a possible filler (${JSON.stringify(fillers.map((f) => [f.start, f.end]))})`
);
check(
  findAcousticFillerCandidates(words, duration, frames, [
    { key: "x", start: 3.4, end: 3.7, beforeText: "", afterText: "", reason: "" },
  ]).length === 0,
  "an existing VAD candidate is not repeated"
);

if (failures) {
  console.error(`\n${failures} audio gap test(s) failed`);
  process.exit(1);
}
console.log("\nAll audio gap tests passed!");
