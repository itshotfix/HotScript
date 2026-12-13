/**
 * Regenerate Speech (Beta): selection rules, slot fitting, voice reference
 * choice, apply/restore round trips, export splitting and the voice track.
 */
import {
  applyRegeneration,
  buildVoiceTrack,
  encodePcm16Wav,
  fitPcmLength,
  MAX_STRETCH,
  parsePcm16Wav,
  pickReferenceWindow,
  planFit,
  prepareVoiceExport,
  regenerationAt,
  resolveRegenerateTarget,
  revertRegeneration,
  sanitizeRegenerations,
  splitRangesByRegenerations,
  voiceLanguageFor,
  WARN_STRETCH,
  type Regeneration,
} from "../lib/regenerate";
import { buildAudioExport, buildVideoExport, parseExportRequest } from "../lib/exportArgs";
import type { Word } from "../lib/types";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function near(a: number, b: number, message: string, eps = 1e-6) {
  if (Math.abs(a - b) > eps) throw new Error(`${message}: expected ${b}, got ${a}`);
}

let nextId = 1;
function w(text: string, start: number, end: number, speaker = 0, deleted = false): Word {
  return { id: nextId++, text, start, end, speaker, deleted };
}

/** A sentence every 0.4 s, words 0.3 s long. */
function sentence(texts: string[], start: number, speaker = 0): Word[] {
  return texts.map((t, i) => w(t, start + i * 0.4, start + i * 0.4 + 0.3, speaker));
}

function silentWav(seconds: number, rate = 24000): Uint8Array {
  return encodePcm16Wav({ sampleRate: rate, samples: new Int16Array(Math.round(seconds * rate)) });
}

function regen(
  partial: Partial<Regeneration> & Pick<Regeneration, "id" | "start" | "end">
): Omit<Regeneration, "originalWords"> {
  return {
    text: "नया वाक्य",
    speaker: 0,
    voiceLanguage: "hi",
    engine: "test",
    audio: new Blob([silentWav(partial.end - partial.start).buffer as ArrayBuffer], {
      type: "audio/wav",
    }),
    stretch: 1,
    createdAt: 1,
    ...partial,
  };
}

async function main() {
  // ── Languages: only what the voice engine speaks ──
  assert(voiceLanguageFor("hinglish") === "hi", "Hinglish speaks through Hindi");
  assert(voiceLanguageFor("hi") === "hi", "Hindi");
  assert(voiceLanguageFor("en") === "en", "English");
  for (const lang of [
    "mr",
    "ur",
    "auto",
    "bn",
    "ta",
    "te",
    "kn",
    "ml",
    "gu",
    "pa",
    "as",
    "or",
  ] as const) {
    assert(voiceLanguageFor(lang) === null, `${lang} is not offered`);
  }

  // ── Fit planning ──
  {
    const short = planFit(1.0, 1.5, 2.5);
    assert(
      short.status === "fits" && short.slot === 1.5 && short.stretch === 1,
      "short line pads to the span"
    );
    const extends_ = planFit(2.0, 1.5, 2.5);
    assert(
      extends_.status === "fits" && extends_.slot === 2.0 && extends_.stretch === 1,
      "extends into the pause"
    );
    const slight = planFit(2.5 * 1.1, 1.5, 2.5);
    assert(slight.status === "fits" && slight.slot === 2.5, "slight overrun fits");
    near(slight.stretch, 1.1, "slight stretch");
    const rushed = planFit(2.5 * 1.3, 1.5, 2.5);
    assert(rushed.status === "rushed", "over WARN_STRETCH is rushed");
    assert(
      rushed.stretch > WARN_STRETCH && rushed.stretch <= MAX_STRETCH,
      "rushed is within limits"
    );
    assert(planFit(2.5 * 1.6, 1.5, 2.5).status === "too-long", "over MAX_STRETCH is refused");
  }

  // ── Selection rules ──
  nextId = 1;
  const a = sentence(["आज", "मैं", "आपको", "बताऊँगा"], 0); // 0..1.5
  const b = sentence(["editing", "को", "fast", "करें"], 2.5); // 2.5..4.0, pause 1.5..2.5
  const c = sentence(["दूसरा", "बोलने", "वाला"], 5, 1); // speaker 1
  const words = [...a, ...b, ...c];
  const duration = 10;
  {
    const r = resolveRegenerateTarget(
      words,
      a.map((x) => x.id),
      [],
      [],
      duration
    );
    assert(r.ok, "plain selection resolves");
    near(r.target.start, 0, "starts at first word");
    near(r.target.end, 1.5, "ends at last word");
    near(r.target.maxEnd, 2.45, "may extend up to the next word minus guard");
    assert(r.target.text === "आज मैं आपको बताऊँगा", "prefill text");
  }
  {
    const r = resolveRegenerateTarget(words, [b[3].id, c[0].id], [], [], duration);
    assert(!r.ok && r.problem === "multiple-speakers", "two speakers refused");
  }
  {
    const del = words.map((x) => (x.id === a[1].id ? { ...x, deleted: true } : x));
    const r = resolveRegenerateTarget(
      del,
      a.map((x) => x.id),
      [{ start: 0.4, end: 0.7 }],
      [],
      duration
    );
    assert(!r.ok && r.problem === "deleted", "deleted word refused");
  }
  {
    const r = resolveRegenerateTarget(
      words,
      a.map((x) => x.id),
      [{ start: 0.75, end: 0.8 }],
      [],
      duration
    );
    assert(!r.ok && r.problem === "crosses-cut", "manual cut inside refused");
  }
  {
    const r = resolveRegenerateTarget(
      words,
      a.map((x) => x.id),
      [{ start: 1.8, end: 2.0 }],
      [],
      duration
    );
    assert(r.ok, "cut after the line is fine");
    near(r.target.maxEnd, 1.8, "room stops at the next cut");
  }
  {
    const long = Array.from({ length: 60 }, (_, i) => w(`w${i}`, i * 0.4, i * 0.4 + 0.3));
    const r = resolveRegenerateTarget(
      long,
      long.map((x) => x.id),
      [],
      [],
      30
    );
    assert(!r.ok && r.problem === "too-long", "over 20 s refused");
  }

  // ── Apply, then restore: back to the exact original words ──
  {
    const r = resolveRegenerateTarget(
      words,
      a.map((x) => x.id),
      [],
      [],
      duration
    );
    assert(r.ok, "target");
    const applied = applyRegeneration(
      words,
      [],
      r.target,
      regen({ id: "r1", start: 0, end: 2.0, text: "आज मैं आपको दिखाऊँगा कैसे" }),
      2.0
    );
    assert(applied.regenerations.length === 1, "one regeneration recorded");
    const fresh = applied.words.filter((x) => x.regenId === "r1");
    assert(fresh.length === 5, "typed tokens become words");
    near(fresh[0].start, 0, "first new word at slot start");
    near(fresh[4].end, 2.0, "last new word ends with the speech");
    assert(
      new Set(applied.words.map((x) => x.id)).size === applied.words.length,
      "ids stay unique"
    );
    assert(
      applied.words.slice(5).every((x, i) => x === words[4 + i]),
      "words after the line untouched"
    );
    assert(
      regenerationAt(1.0, applied.regenerations)?.id === "r1",
      "regeneration found inside the slot"
    );
    assert(regenerationAt(2.1, applied.regenerations) === null, "nothing after the slot");

    // Regenerating over part of it replaces the whole line, keeping the real originals.
    const again = resolveRegenerateTarget(
      applied.words,
      [fresh[2].id],
      [],
      applied.regenerations,
      duration
    );
    assert(again.ok, "second target");
    assert(
      again.target.replaces.length === 1 && again.target.from === 0 && again.target.to === 4,
      "widened to the whole earlier line"
    );
    const second = applyRegeneration(
      applied.words,
      applied.regenerations,
      again.target,
      regen({ id: "r2", start: 0, end: 1.8 }),
      1.8
    );
    assert(
      second.regenerations.length === 1 && second.regenerations[0].id === "r2",
      "earlier line replaced"
    );
    assert(
      JSON.stringify(second.regenerations[0].originalWords) === JSON.stringify(a),
      "originals are still the recorded words"
    );

    const back = revertRegeneration(second.words, second.regenerations, "r2");
    assert(back, "revert works");
    assert(back.regenerations.length === 0, "regeneration dropped");
    assert(JSON.stringify(back.words) === JSON.stringify(words), "words restored exactly");
  }

  // ── Voice reference: clean, continuous, one speaker ──
  {
    nextId = 100;
    const ref: Word[] = [
      ...sentence(["um", "so"], 0),
      ...sentence(
        Array.from({ length: 30 }, (_, i) => `शब्द${i}`),
        2
      ), // 2..13.9 continuous
      ...sentence(["other", "speaker"], 15, 1),
    ];
    const win = pickReferenceWindow(ref, 0, (t) => t === "um");
    assert(win, "finds a window");
    assert(win.start >= 2 - 1e-9, "skips the filler");
    assert(win.end - win.start <= 12 + 1e-9 && win.end - win.start >= 4, "within 4..12 s");
    assert(!win.text.includes("um"), "no fillers in the text");
    assert(
      pickReferenceWindow(ref, 1, () => false) === null,
      "speaker with < 4 s has no reference"
    );
    // Regenerated audio is never used as a reference.
    const covered = pickReferenceWindow(ref, 0, () => false, [
      { ...regen({ id: "x", start: 0, end: 20 }), originalWords: [] },
    ]);
    assert(covered === null, "regenerated span excluded");
  }

  // ── Export: split kept ranges at regeneration edges ──
  {
    const regens: Regeneration[] = [
      { ...regen({ id: "r1", start: 1, end: 3, stretch: 1.2 }), originalWords: [] },
      { ...regen({ id: "r2", start: 5, end: 6 }), originalWords: [] },
    ];
    const offsets = new Map([
      ["r1", 0],
      ["r2", 2.4],
    ]);
    const split = splitRangesByRegenerations(
      [
        { start: 0, end: 2, speed: 1 },
        { start: 2.5, end: 7, speed: 2 },
      ],
      regens,
      offsets
    );
    const shape = split.map((r) => [
      r.start,
      r.end,
      r.speed,
      r.voice ? +r.voice.offset.toFixed(6) : null,
    ]);
    const expected = [
      [0, 1, 1, null],
      [1, 2, 1, 0],
      [2.5, 3, 2, +(1.5 * 1.2).toFixed(6)],
      [3, 5, 2, null],
      [5, 6, 2, 2.4],
      [6, 7, 2, null],
    ];
    assert(
      JSON.stringify(shape) === JSON.stringify(expected),
      `split ranges\n${JSON.stringify(shape)}`
    );
  }

  // ── Voice track + export request round trip ──
  {
    const regens: Regeneration[] = [
      { ...regen({ id: "r1", start: 1, end: 2 }), originalWords: [] },
      {
        ...regen({
          id: "r2",
          start: 4,
          end: 4.5,
          stretch: 1.2,
          audio: new Blob([silentWav(0.6).buffer as ArrayBuffer]),
        }),
        originalWords: [],
      },
      { ...regen({ id: "unused", start: 8, end: 9 }), originalWords: [] },
    ];
    const prepared = await prepareVoiceExport([{ start: 0, end: 6 }], regens);
    assert(prepared.voiceTrack, "voice track built");
    const pcm = parsePcm16Wav(prepared.voiceTrack);
    assert(pcm && pcm.sampleRate === 24000, "track is 24 kHz PCM16");
    near(
      pcm.samples.length / pcm.sampleRate,
      1 + 0.6,
      "only kept regenerations, each slot × stretch",
      1e-3
    );
    const voiced = prepared.ranges.filter((r) => r.voice);
    assert(voiced.length === 2, "two voiced pieces");
    near(voiced[1].voice!.offset, 1, "second line starts after the first");

    const video = buildVideoExport(prepared.ranges, {});
    assert(
      video.filter.includes("[1:a]atrim=start=0.000000:end=1.000000"),
      "first line reads the voice track"
    );
    assert(video.filter.includes("atempo=1.2"), "stretched line is sped up");
    assert(video.filter.includes("apad,atrim=end=0.500000"), "padded to the video piece");
    const audio = buildAudioExport(prepared.ranges, { format: "wav" });
    assert(audio.filter.split("[1:a]").length === 3, "audio export reads both lines");

    const request = {
      kind: "video",
      keepRanges: prepared.ranges,
      editedDuration: 6,
      options: { withAudio: true, format: "mp4", resolution: "original", maintainPitch: true },
      voiceTrack: prepared.voiceTrack,
    };
    const parsed = parseExportRequest(request);
    assert(
      parsed?.voiceTrack && parsed.keepRanges.filter((r) => r.voice).length === 2,
      "request with voice parses"
    );
    assert(
      parseExportRequest({ ...request, voiceTrack: undefined }) === null,
      "voiced ranges without a track refused"
    );
    assert(
      parseExportRequest({ ...request, keepRanges: [{ start: 0, end: 6 }] }) === null,
      "track without voiced ranges refused"
    );
    assert(
      parseExportRequest({ ...request, options: { ...request.options, withAudio: false } }) ===
        null,
      "silent video with a voice track refused"
    );
    assert(
      parseExportRequest({
        ...request,
        keepRanges: [{ start: 0, end: 1, voice: { offset: 0, stretch: 9 } }],
      }) === null,
      "absurd stretch refused"
    );
    assert(
      parseExportRequest({ ...request, voiceTrack: new Uint8Array(10) }) === null,
      "non-WAV track refused"
    );
    const none = await prepareVoiceExport([{ start: 0, end: 0.5 }], regens);
    assert(
      none.voiceTrack === null && none.ranges.every((r) => !r.voice),
      "no regeneration kept, no track"
    );
  }

  // ── WAV helpers ──
  {
    const pcm = parsePcm16Wav(silentWav(0.5));
    assert(pcm, "parse");
    assert(fitPcmLength(pcm, 0.75).samples.length === 18000, "pad");
    assert(fitPcmLength(pcm, 0.25).samples.length === 6000, "trim");
    const track = buildVoiceTrack([
      { id: "a", pcm },
      { id: "b", pcm },
    ]);
    near(track!.offsets.get("b")!, 0.5, "offset of second item");
    assert(buildVoiceTrack([]) === null, "empty track");
  }

  // ── Saved projects: damaged records are dropped ──
  {
    const good = { ...regen({ id: "g", start: 1, end: 2 }), originalWords: [] };
    const list = sanitizeRegenerations([
      good,
      { ...good, id: "bad-stretch", stretch: 5 },
      { ...good, id: "bad-lang", voiceLanguage: "mr" },
      { ...good, id: "overlap", start: 1.5, end: 2.5 },
      { ...good, id: "no-audio", audio: "x" },
      null,
    ]);
    assert(list.length === 1 && list[0].id === "g", `sanitize kept ${list.map((r) => r.id)}`);
    assert(sanitizeRegenerations(undefined).length === 0, "missing is empty");
  }

  console.log("ALL REGENERATE TESTS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
