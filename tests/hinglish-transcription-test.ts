import fs from "node:fs";
import path from "node:path";
import { getCutRanges, getKeepRanges } from "../lib/edits";
import { cleanTranscript } from "../lib/hallucinations";
import {
  buildWordsFromWhisperX,
  normalizeHinglishWords,
} from "../lib/hinglish";
import { DEFAULT_TRANSCRIPT_LANGUAGE, type TranscriptLanguage } from "../lib/languages";
import { serializeTranscript } from "../lib/serializeTranscript";
import { useEditorStore } from "../lib/store";
import { findActiveWordId } from "../lib/transcript";
import type { Word } from "../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function wordsFromSentence(sentence: string, startAt = 0.5, step = 0.35): Word[] {
  return sentence
    .split(/\s+/)
    .filter(Boolean)
    .map((text, idx) => ({
      id: idx,
      text,
      start: Number((startAt + idx * step).toFixed(3)),
      end: Number((startAt + idx * step + 0.28).toFixed(3)),
      speaker: 0,
      deleted: false,
    }));
}

function joinWords(words: Word[]): string {
  return words.map((w) => w.text).join(" ");
}

function assertNormalizedSentence(
  input: string,
  expected: string,
  mode: TranscriptLanguage,
  label: string
) {
  const inputWords = wordsFromSentence(input);
  const { words: out } = normalizeHinglishWords(inputWords, mode);
  const actual = joinWords(out);
  assert(
    actual === expected,
    `${label}: expected "${expected}", got "${actual}"`
  );
  // Timestamp & metadata integrity check
  assert(
    out.length === inputWords.length,
    `${label}: word count changed (${inputWords.length} -> ${out.length})`
  );
  for (let i = 0; i < out.length; i++) {
    assert(out[i].id === inputWords[i].id, `${label}: id shifted at ${i}`);
    assert(
      out[i].start === inputWords[i].start && out[i].end === inputWords[i].end,
      `${label}: timestamps shifted at ${i}`
    );
    assert(
      out[i].speaker === inputWords[i].speaker &&
        out[i].deleted === inputWords[i].deleted,
      `${label}: speaker/deleted changed at ${i}`
    );
  }
}

// --- Test 1: Hindi + English ---
assertNormalizedSentence(
  "तो guys, आज हम एक नया AI tool बनाने वाले हैं।",
  "तो guys, आज हम एक नया AI tool बनाने वाले हैं।",
  "hinglish",
  "Test 1 (mixed script preserved)"
);
assertNormalizedSentence(
  "तो गाइज, आज हम एक नया एआई टूल बनाने वाले हैं।",
  "तो guys, आज हम एक नया AI tool बनाने वाले हैं।",
  "hinglish",
  "Test 1 (transliterated English restored)"
);

// --- Test 2: English inside Hindi ---
assertNormalizedSentence(
  "मैंने इस video को Premiere Pro में edit किया है।",
  "मैंने इस video को Premiere Pro में edit किया है।",
  "hinglish",
  "Test 2 (mixed script preserved)"
);
assertNormalizedSentence(
  "मैंने इस वीडियो को प्रीमियर प्रो में एडिट किया है।",
  "मैंने इस video को Premiere Pro में edit किया है।",
  "hinglish",
  "Test 2 (transliterated English + Premiere Pro restored)"
);

// --- Test 3: Hindi only ---
assertNormalizedSentence(
  "आज मौसम बहुत अच्छा है।",
  "आज मौसम बहुत अच्छा है।",
  "hinglish",
  "Test 3 (Hindi only in Hinglish mode)"
);
assertNormalizedSentence(
  "आज मौसम बहुत अच्छा है।",
  "आज मौसम बहुत अच्छा है।",
  "hi",
  "Test 3 (Hindi only in Hindi mode)"
);

// --- Test 4: English only ---
assertNormalizedSentence(
  "Today we are building a new application.",
  "Today we are building a new application.",
  "hinglish",
  "Test 4 (English only in Hinglish mode)"
);
assertNormalizedSentence(
  "Today we are building a new application.",
  "Today we are building a new application.",
  "en",
  "Test 4 (English only in English mode)"
);
assertNormalizedSentence(
  "This is a test to see me in the main park or not.",
  "This is a test to see me in the main park or not.",
  "hinglish",
  "Test 4 (ambiguous English words not turned into Devanagari)"
);

// --- Test 5: Technical terminology ---
assertNormalizedSentence(
  "हम इस application में local AI models और WhisperX use करेंगे।",
  "हम इस application में local AI models और WhisperX use करेंगे।",
  "hinglish",
  "Test 5 (mixed technical terminology)"
);
assertNormalizedSentence(
  "हम इस एप्लीकेशन में लोकल एआई मॉडल्स और व्हिस्परएक्स यूज करेंगे।",
  "हम इस application में local AI models और WhisperX use करेंगे।",
  "hinglish",
  "Test 5 (transliterated tech terms restored)"
);

// --- Test 6: Brand names and proper nouns ---
assertNormalizedSentence(
  "मैंने Ollama और Qwen अपने computer पर install किया है।",
  "मैंने Ollama और Qwen अपने computer पर install किया है।",
  "hinglish",
  "Test 6 (brand names preserved)"
);
assertNormalizedSentence(
  "मैंने ओलामा और क्वेन अपने कंप्यूटर पर इंस्टॉल किया है।",
  "मैंने Ollama और Qwen अपने computer पर install किया है।",
  "hinglish",
  "Test 6 (transliterated brands + computer/install restored)"
);

// --- Context-gated Roman Hindi fallback ---
assertNormalizedSentence(
  "तो guys, aaj hum ek नया tool banane wale hain.",
  "तो guys, आज hum ek नया tool बनाने वाले हैं.",
  "hinglish",
  "Roman Hindi unambiguous tokens restored only in Hindi context"
);

// --- Test 7: Timestamp integrity, WhisperX parsing, fallback timing, playback, and editing ---
{
  const whisperxOutput = {
    mode: "hinglish",
    task: "transcribe",
    language: "hi",
    segments: [
      {
        start: 0.2,
        end: 2.6,
        text: "तो गाइज, आज 2026 में एआई टूल",
        speaker: "SPEAKER_00",
        words: [
          { word: "तो", start: 0.2, end: 0.45 },
          { word: "गाइज,", start: 0.46, end: 0.85 },
          { word: "आज", start: 0.9, end: 1.2 },
          // Simulate an unaligned numeral token lacking start/end
          { word: "2026" },
          { word: "में", start: 1.55, end: 1.8 },
          { word: "एआई", start: 1.85, end: 2.2 },
          { word: "टूल", start: 2.22, end: 2.58 },
        ],
      },
      {
        start: 3.0,
        end: 4.2,
        // Simulate a segment where WhisperX alignment returned no words[]
        text: "Premiere Pro edit",
        words: [],
      },
    ],
  };

  const { rawWords, words, changes } = buildWordsFromWhisperX(
    whisperxOutput,
    "hinglish"
  );

  assert(words.length === 10, `expected 10 words, got ${words.length}`);
  assert(
    joinWords(words) === "तो guys, आज 2026 में AI tool Premiere Pro edit",
    `unexpected parsed transcript: ${joinWords(words)}`
  );
  assert(changes.length === 3, `expected 3 normalizations, got ${changes.length}`);
  assert(rawWords[1].text === "गाइज,", "rawWords keeps original WhisperX token");

  // Every word has valid monotonic timestamps and zero drift from rawWords
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const raw = rawWords[i];
    assert(Number.isFinite(w.start) && Number.isFinite(w.end), `finite times at ${i}`);
    assert(w.start >= 0 && w.end > w.start, `positive duration at ${i}`);
    assert(w.start === raw.start && w.end === raw.end, `no timestamp drift at ${i}`);
    if (i > 0) {
      assert(w.start >= words[i - 1].start, `non-decreasing start at ${i}`);
    }
  }
  // Interpolated numeral "2026" sits cleanly between "आज" (end 1.2) and "में" (start 1.55)
  assert(
    words[3].start >= 1.2 && words[3].end <= 1.55,
    `interpolated numeral out of bounds: ${words[3].start}-${words[3].end}`
  );

  // Playback lookup & cut/keep range compatibility
  assert(findActiveWordId(words, 0.5) === 1, "active word lookup finds 'guys,'");
  assert(findActiveWordId(words, 1.95) === 5, "active word lookup finds 'AI'");

  // Editing one word via store does not corrupt neighboring timestamps
  useEditorStore.getState().setWords(words);
  const beforeNeighbors = useEditorStore.getState().words.map((w) => ({
    start: w.start,
    end: w.end,
  }));
  useEditorStore.getState().correctWords([5], "Gemini");
  const afterEdit = useEditorStore.getState().words;
  assert(afterEdit[5].text === "Gemini", "word correction updated text");
  assert(
    afterEdit[5].start === beforeNeighbors[5].start &&
      afterEdit[5].end === beforeNeighbors[5].end,
    "single-word correction kept exact bounds"
  );
  assert(
    afterEdit[4].start === beforeNeighbors[4].start &&
      afterEdit[4].end === beforeNeighbors[4].end &&
      afterEdit[6].start === beforeNeighbors[6].start &&
      afterEdit[6].end === beforeNeighbors[6].end,
    "neighboring timestamps untouched after edit"
  );

  useEditorStore.getState().deleteWords([1]);
  const cuts = getCutRanges(useEditorStore.getState().words, 5.0);
  const keeps = getKeepRanges(cuts, 5.0);
  assert(cuts.length === 1 && keeps.length === 2, "cut/keep ranges derive cleanly");
}

// --- Unicode matra preservation & SRT danda sentence split ---
{
  const hindiWords = wordsFromSentence("मैं में माँ आज मौसम बहुत अच्छा है।");
  const cleaned = cleanTranscript(hindiWords);
  assert(
    cleaned.length === hindiWords.length,
    "cleanTranscript must not drop Hindi words by stripping matras"
  );
  const srt = serializeTranscript(hindiWords, "srt", {
    editedTimeline: false,
    shortCues: true,
    speakerLabels: false,
  });
  assert(srt.includes("अच्छा है।"), "SRT retains Devanagari text and danda");
}

// --- Pipeline wiring & anti-translation guards ---
{
  assert(
    DEFAULT_TRANSCRIPT_LANGUAGE === "hinglish",
    "DEFAULT_TRANSCRIPT_LANGUAGE must be hinglish"
  );

  const routeSrc = fs.readFileSync(
    path.join(process.cwd(), "app/api/transcribe/route.server.ts"),
    "utf8"
  );
  assert(
    routeSrc.includes("scripts") && routeSrc.includes("whisperx_transcribe.py"),
    "API route invokes repo WhisperX runner"
  );
  assert(
    routeSrc.includes('form.get("language")'),
    "API route reads language from request form"
  );
  assert(
    !routeSrc.includes('"-InitialPrompt", ""'),
    "API route must not blank out initial prompt"
  );

  const hookSrc = fs.readFileSync(
    path.join(process.cwd(), "hooks/useTranscriber.ts"),
    "utf8"
  );
  assert(
    hookSrc.includes('form.append("language", transcriptLanguage)'),
    "useTranscriber sends selected language to /api/transcribe"
  );

  const pySrc = fs.readFileSync(
    path.join(process.cwd(), "scripts/whisperx_transcribe.py"),
    "utf8"
  );
  assert(
    pySrc.includes('task = "transcribe"') && !pySrc.includes('task = "translate"'),
    "WhisperX runner must enforce task='transcribe' and never translate"
  );

  const workerSrc = fs.readFileSync(
    path.join(process.cwd(), "workers/transcription.worker.ts"),
    "utf8"
  );
  assert(
    workerSrc.includes('task: "transcribe"'),
    "Browser Whisper worker explicitly sets task: 'transcribe'"
  );
}

// --- Test 8: Urdu-to-Devanagari script policy & mixed-script preservation (Phase 2E) ---
{
  // Case 1 & 4: Hindi speech misemitted in Urdu script in Hinglish / Hindi mode -> Devanagari
  assertNormalizedSentence(
    "مجھے کچھ چیزیں سیکھنی ہیں",
    "मुझे कुछ चीज़ें सीखनी हैं",
    "hinglish",
    "Phase 2E Case 4 (Urdu-script Hindi -> Devanagari in Hinglish mode)"
  );
  assertNormalizedSentence(
    "مجھے کچھ چیزیں سیکھنی ہیں",
    "मुझे कुछ चीज़ें सीखनी हैं",
    "hi",
    "Phase 2E Case 1 (Urdu-script Hindi -> Devanagari in Hindi mode)"
  );

  // Case 2 & 3: Mixed code-switched Hinglish preserves English Latin tokens untouched
  assertNormalizedSentence(
    "مجھے کچھ چیزیں learn کرنی ہیں",
    "मुझे कुछ चीज़ें learn करनी हैं",
    "hinglish",
    "Phase 2E Case 2 (Hinglish Urdu-script Hindi + English Latin)"
  );
  assertNormalizedSentence(
    "میں اپنے MacBook پر ویڈیو edit کر رہا ہوں۔",
    "मैं अपने MacBook पर video edit कर रहा हूँ।",
    "hinglish",
    "Phase 2E Case 3 & 8 (First-person मैं disambiguation, MacBook proper noun, loanword, danda)"
  );

  // Case 5: Explicit Urdu mode stays in Urdu script untouched
  assertNormalizedSentence(
    "مجھے کچھ چیزیں سیکھنی ہیں",
    "مجھے کچھ چیزیں سیکھنی ہیں",
    "ur",
    "Phase 2E Case 5 (Explicit Urdu mode preserved in Urdu script)"
  );

  // Case 6: Marathi stays in Devanagari
  assertNormalizedSentence(
    "मला काही गोष्टी शिकायच्या आहेत.",
    "मला काही गोष्टी शिकायच्या आहेत.",
    "mr",
    "Phase 2E Case 6 (Marathi stays in Devanagari)"
  );

  // Case 7 & 8: Matras, conjuncts (संयुक्त अक्षर), nukta, numbers & English proper nouns
  assertNormalizedSentence(
    "2026 میں بالکل صحیح فیصلہ کریں، کیونکہ YouTube پر فرق پڑتا ہے۔",
    "2026 में बिल्कुल सही फ़ैसला करें, क्योंकि YouTube पर फ़र्क़ पड़ता है।",
    "hinglish",
    "Phase 2E Case 7 & 8 (Contextual میں->में, nukta words फ़ैसला/फ़र्क़, conjuncts, numbers, YouTube)"
  );

  // Ambiguous / unsupported Arabic ligature token is preserved verbatim & flagged for review
  const ligatureInput: Word[] = [
    { id: 0, text: "یہ", start: 0.1, end: 0.3, speaker: 0, deleted: false },
    { id: 1, text: "ﷺ", start: 0.35, end: 0.7, speaker: 0, deleted: false },
    { id: 2, text: "بھارت", start: 0.75, end: 1.1, speaker: 0, deleted: false },
  ];
  const { words: checked } = normalizeHinglishWords(ligatureInput, "hinglish");
  assert(
    checked[0].text === "यह" &&
      checked[1].text === "ﷺ" &&
      checked[1].unicodeIssue === "script-review" &&
      checked[2].start === 0.75 &&
      checked[2].end === 1.1,
    "Unconvertible Arabic ligature preserved verbatim with unicodeIssue='script-review' and valid timestamps"
  );
}

console.log("ALL HINGLISH TRANSCRIPTION TESTS PASSED");
