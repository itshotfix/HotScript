import {
  isIndicRomanLanguage,
  TRANSCRIPT_LANGUAGES,
  type TranscriptLanguage,
} from "./languages";
import {
  BRAHMIC_INDIC_RE,
  brahmicToDevanagari,
} from "./indicScripts";
import { transliterateBrahmicToRoman } from "./indicRoman";
import type { Word } from "./types";
import { inspectAndNormalizeText } from "./unicode";
import { applyLatinForEnglish } from "./loanwords";
import {
  convertUrduTokenToDevanagari,
  hasUrduScript,
  normalizeUrduDigitsAndPunct,
} from "./urduToDevanagari";

export interface WordNormalization {
  id: number;
  before: string;
  after: string;
  rule:
    | "brand-devanagari"
    | "loanword-devanagari"
    | "brand-case"
    | "roman-hindi"
    | "urdu-to-devanagari"
    | "english-latin"
    | "indic-roman";
}

export interface HinglishNormalizationResult {
  words: Word[];
  changes: WordNormalization[];
}

export interface WhisperXWordInput {
  word?: unknown;
  text?: unknown;
  start?: unknown;
  end?: unknown;
  speaker?: unknown;
}

export interface WhisperXSegmentInput {
  start?: unknown;
  end?: unknown;
  text?: unknown;
  speaker?: unknown;
  language?: unknown;
  words?: unknown;
}

export interface WhisperXJsonInput {
  segments?: unknown;
  language?: unknown;
}

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const ASCII_WORD_RE = /^[A-Za-z]+$/;

/**
 * Brand names, acronyms, and proper technical nouns that Whisper occasionally
 * transliterates into Devanagari when decoding with `language="hi"`.
 * Every entry is strictly 1-to-1 (no whitespace) so word alignment stays exact.
 */
const DEVANAGARI_BRAND_TERMS: Record<string, string> = {
  "एआई": "AI",
  "ए.आई": "AI",
  "प्रीमियर": "Premiere",
  "ओलामा": "Ollama",
  "ओल्लामा": "Ollama",
  "क्वेन": "Qwen",
  "व्हिस्परएक्स": "WhisperX",
  "विस्परएक्स": "WhisperX",
  "व्हिस्पर": "Whisper",
  "विस्पर": "Whisper",
  "यूट्यूब": "YouTube",
  "चैटजीपीटी": "ChatGPT",
  "जेमिनी": "Gemini",
  "एफएफएमपेग": "FFmpeg",
  "नेक्स्टजेएस": "Next.js",
  "पायथन": "Python",
  "जावास्क्रिप्ट": "JavaScript",
  "टाइपस्क्रिप्ट": "TypeScript",
  "रिएक्ट": "React",
  "इंस्टाग्राम": "Instagram",
  "व्हाट्सएप": "WhatsApp",
  "व्हाट्सऐप": "WhatsApp",
  "गूगल": "Google",
  "एप्पल": "Apple",
  "विंडोज": "Windows",
  "विंडोज़": "Windows",
  "लिनक्स": "Linux",
  "गिटहब": "GitHub",
  "हॉटस्क्रिप्ट": "HotScript",
};

/**
 * Unambiguous English words / creator & tech terms that Whisper `large-v3`
 * sometimes emits in Devanagari phonetic spelling in Hindi mode.
 * Native Hindi vocabulary is deliberately excluded from this map.
 */
const DEVANAGARI_ENGLISH_WORDS: Record<string, string> = {
  "गाइज": "guys",
  "गाइज़": "guys",
  "वीडियो": "video",
  "विडिओ": "video",
  "वीडियोज": "videos",
  "वीडियोज़": "videos",
  "ऑडियो": "audio",
  "टूल": "tool",
  "टूल्स": "tools",
  "एडिट": "edit",
  "एडिटिंग": "editing",
  "एडिटर": "editor",
  "टेस्ट": "test",
  "टेस्टिंग": "testing",
  "प्रोजेक्ट": "project",
  "प्रोजेक्ट्स": "projects",
  "एप्लीकेशन": "application",
  "एप्लिकेशन": "application",
  "ऐप": "app",
  "ऐप्स": "apps",
  "लोकल": "local",
  "मॉडल": "model",
  "मॉडल्स": "models",
  "यूज": "use",
  "यूज़": "use",
  "कंप्यूटर": "computer",
  "कम्प्यूटर": "computer",
  "लैपटॉप": "laptop",
  "इंस्टॉल": "install",
  "इंस्टाल": "install",
  "इंस्टॉलेशन": "installation",
  "सॉफ्टवेयर": "software",
  "हार्डवेयर": "hardware",
  "सिस्टम": "system",
  "कोड": "code",
  "कोडिंग": "coding",
  "फाइल": "file",
  "फाइल्स": "files",
  "फोल्डर": "folder",
  "चैनल": "channel",
  "सब्सक्राइब": "subscribe",
  "लाइक": "like",
  "शेयर": "share",
  "कमेंट": "comment",
  "कमेंट्स": "comments",
  "टाइमलाइन": "timeline",
  "ट्रांसक्रिप्ट": "transcript",
  "ट्रांसक्रिप्शन": "transcription",
  "एक्सपोर्ट": "export",
  "इंपोर्ट": "import",
  "इम्पोर्ट": "import",
  "अपलोड": "upload",
  "डाउनलोड": "download",
  "ऑनलाइन": "online",
  "ऑफलाइन": "offline",
  "इंटरनेट": "internet",
  "वेबसाइट": "website",
  "ब्राउज़र": "browser",
  "ब्राउजर": "browser",
  "सर्वर": "server",
  "डेटा": "data",
  "डेटाबेस": "database",
  "टेक्स्ट": "text",
  "इमेज": "image",
  "कैमरा": "camera",
  "माइक": "mic",
  "माइक्रोफोन": "microphone",
  "स्क्रीन": "screen",
  "रेंडर": "render",
  "रेंडरिंग": "rendering",
  "फीचर": "feature",
  "फीचर्स": "features",
  "अपडेट": "update",
  "वर्जन": "version",
  "वर्ज़न": "version",
  "सेटिंग": "setting",
  "सेटिंग्स": "settings",
  "ऑप्शन": "option",
  "ऑप्शंस": "options",
  "लैंग्वेज": "language",
  "स्क्रिप्ट": "script",
  "प्रॉम्प्ट": "prompt",
  "क्लिप": "clip",
  "क्लिप्स": "clips",
  "रिजल्ट": "result",
  "रिजल्ट्स": "results",
  "प्रॉब्लम": "problem",
  "सलूशन": "solution",
  "सॉल्यूशन": "solution",
  "टुटोरियल": "tutorial",
  "ट्यूटोरियल": "tutorial",
  "स्टार्ट": "start",
  "चेक": "check",
  "क्लिक": "click",
  "ओपन": "open",
  "सेव": "save",
  "डिलीट": "delete",
  "क्रिएट": "create",
  "रिप्लेस": "replace",
  "डिफॉल्ट": "default",
  "ऑटो": "auto",
  "मैनुअल": "manual",
  "स्पीड": "speed",
  "क्वालिटी": "quality",
  "परफॉर्मेंस": "performance",
  "मेमोरी": "memory",
  "प्रोसेस": "process",
  "प्रोसेसिंग": "processing",
  "बैकग्राउंड": "background",
  "फ्रंटएंड": "frontend",
  "बैकएंड": "backend",
  "फ्रेमवर्क": "framework",
  "लाइब्रेरी": "library",
  "प्लगइन": "plugin",
  "टर्मिनल": "terminal",
  "कमांड": "command",
  "एरर": "error",
  "फिक्स": "fix",
  "बग": "bug",
  "यूजर": "user",
  "यूज़र": "user",
  "डेवलपर": "developer",
  "कंटेंट": "content",
  "क्रिएटर": "creator",
  "क्रिएटर्स": "creators",
  "पॉडकास्ट": "podcast",
  "सबटाइटल": "subtitle",
  "सबटाइटल्स": "subtitles",
  "कैप्शन": "caption",
  "कैप्शंस": "captions",
  "थैंक्स": "thanks",
  "सॉरी": "sorry",
  "प्लीज": "please",
  "हेलो": "hello",
  "हेल्लो": "hello",
  "ओके": "OK",
  "प्रो": "Pro",
};

/** Casing restoration for Latin tech acronyms & brands in mixed-script speech. */
const LATIN_BRAND_CASE: Record<string, string> = {
  ai: "AI",
  whisperx: "WhisperX",
  ollama: "Ollama",
  qwen: "Qwen",
  chatgpt: "ChatGPT",
  youtube: "YouTube",
  ffmpeg: "FFmpeg",
  nextjs: "Next.js",
  gpu: "GPU",
  cpu: "CPU",
  api: "API",
  wav: "WAV",
  mp4: "MP4",
  srt: "SRT",
  vtt: "VTT",
  hotscript: "HotScript",
};

/**
 * Strictly unambiguous Romanized Hindi tokens (never valid English words),
 * applied ONLY when the surrounding context is Hindi/Hinglish.
 * Common English words ("is", "to", "me", "main", "par", "or", "the", "in")
 * are intentionally NEVER included here.
 */
const ROMAN_HINDI_TO_DEVANAGARI: Record<string, string> = {
  aaj: "आज",
  abhi: "अभी",
  yahan: "यहाँ",
  wahan: "वहाँ",
  kaise: "कैसे",
  kyunki: "क्योंकि",
  lekin: "लेकिन",
  bahut: "बहुत",
  bohot: "बहुत",
  bahot: "बहुत",
  accha: "अच्छा",
  achha: "अच्छा",
  mausam: "मौसम",
  banane: "बनाने",
  wala: "वाला",
  wali: "वाली",
  wale: "वाले",
  karenge: "करेंगे",
  karna: "करना",
  karne: "करने",
  kiya: "किया",
  raha: "रहा",
  rahe: "रहे",
  rahi: "रही",
  apne: "अपने",
  mera: "मेरा",
  meri: "मेरी",
  mere: "मेरे",
  hamara: "हमारा",
  humara: "हमारा",
  tumhara: "तुम्हारा",
  aapka: "आपका",
  bilkul: "बिल्कुल",
  zaroor: "ज़रूर",
  shayad: "शायद",
  phir: "फिर",
  kuch: "कुछ",
  dosto: "दोस्तों",
  yaar: "यार",
  samajh: "समझ",
  dekho: "देखो",
  suno: "सुनो",
  chalo: "चलो",
  matlab: "मतलब",
  hain: "हैं",
  nahi: "नहीं",
  nahin: "नहीं",
  toh: "तो",
  mein: "में",
  aur: "और",
};

function splitPunctuation(token: string): {
  lead: string;
  core: string;
  trail: string;
} {
  const leadMatch = token.match(/^([^\p{L}\p{M}\p{N}]+)/u);
  const lead = leadMatch ? leadMatch[1] : "";
  const rest = token.slice(lead.length);
  const trailMatch = rest.match(/([^\p{L}\p{M}\p{N}]+)$/u);
  const trail = trailMatch ? trailMatch[1] : "";
  const core = trail ? rest.slice(0, rest.length - trail.length) : rest;
  return { lead, core, trail };
}

function hasDevanagari(text: string): boolean {
  return DEVANAGARI_RE.test(text);
}

/** Whether a neighborhood of words already establishes Hindi/Hinglish context. */
function hasHindiContext(cores: string[], index: number): boolean {
  let hindiHints = 0;
  const from = Math.max(0, index - 6);
  const to = Math.min(cores.length - 1, index + 6);
  for (let i = from; i <= to; i++) {
    const c = cores[i];
    if (!c) continue;
    if (hasDevanagari(c)) return true;
    if (ROMAN_HINDI_TO_DEVANAGARI[c.toLowerCase()]) hindiHints++;
  }
  return hindiHints >= 2;
}

/**
 * Deterministic, 1-to-1 post-alignment script normalizer for Hinglish/Hindi.
 *
 * - Never translates Hindi into English or English into Hindi.
 * - Never changes word count, ids, speakers, or `start`/`end` timestamps.
 * - Preserves English-only sentences verbatim.
 */
export function normalizeHinglishWords(
  words: Word[],
  mode: TranscriptLanguage
): HinglishNormalizationResult {
  if (words.length === 0) return { words, changes: [] };

  const inspected = words.map((w) => {
    const check = inspectAndNormalizeText(w.text);
    const nextIssue = check.hadReplacementChar
      ? ("replacement-char" as const)
      : w.unicodeIssue === "script-review"
        ? ("script-review" as const)
        : undefined;
    if (check.text === w.text && nextIssue === w.unicodeIssue) {
      return w;
    }
    return {
      ...w,
      text: check.text,
      unicodeIssue: nextIssue,
    };
  });

  const indicRoman = isIndicRomanLanguage(mode);
  if (
    mode !== "hinglish" &&
    mode !== "hi" &&
    mode !== "mr" &&
    mode !== "auto" &&
    !indicRoman
  ) {
    return { words: inspected, changes: [] };
  }

  const parts = inspected.map((w) => splitPunctuation(w.text));
  const cores = parts.map((p) => p.core);
  const changes: WordNormalization[] = [];

  const normalized = inspected.map((word, index) => {
    const { lead, core, trail } = parts[index];
    if (!core) return word;

    let nextLead = lead;
    let nextTrail = trail;
    let nextCore = core;
    let rule: WordNormalization["rule"] | null = null;
    let markScriptReview = false;

    if (indicRoman) {
      if (BRAHMIC_INDIC_RE.test(core)) {
        const deva = brahmicToDevanagari(core);
        if (DEVANAGARI_BRAND_TERMS[deva]) {
          nextCore = DEVANAGARI_BRAND_TERMS[deva];
          rule = "brand-devanagari";
        } else if (DEVANAGARI_ENGLISH_WORDS[deva]) {
          nextCore = DEVANAGARI_ENGLISH_WORDS[deva];
          rule = "loanword-devanagari";
        } else {
          nextCore = transliterateBrahmicToRoman(
            core,
            TRANSCRIPT_LANGUAGES[mode].script
          );
          rule = "indic-roman";
        }
      } else if (ASCII_WORD_RE.test(core)) {
        const lower = core.toLowerCase();
        if (LATIN_BRAND_CASE[lower] && core !== LATIN_BRAND_CASE[lower]) {
          nextCore = LATIN_BRAND_CASE[lower];
          rule = "brand-case";
        }
      }
    } else if (
      (mode === "hinglish" || mode === "hi" || mode === "mr") &&
      hasUrduScript(core)
    ) {
      const prevTrail = index > 0 ? parts[index - 1].trail : "";
      const afterSentenceBreak =
        index === 0 || /[।.?!]$/.test(prevTrail.trim());
      const res = convertUrduTokenToDevanagari(core, {
        prevCore: index > 0 ? cores[index - 1] : undefined,
        nextCore: index + 1 < cores.length ? cores[index + 1] : undefined,
        afterSentenceBreak,
      });
      if (res.converted) {
        nextCore = res.text;
        nextLead = normalizeUrduDigitsAndPunct(lead);
        nextTrail = normalizeUrduDigitsAndPunct(trail);
        rule = "urdu-to-devanagari";
        if (DEVANAGARI_BRAND_TERMS[nextCore]) {
          nextCore = DEVANAGARI_BRAND_TERMS[nextCore];
        } else if (mode === "hinglish" && DEVANAGARI_ENGLISH_WORDS[nextCore]) {
          nextCore = DEVANAGARI_ENGLISH_WORDS[nextCore];
        }
      } else if (res.needsReview) {
        markScriptReview = true;
      }
    } else if (hasDevanagari(core)) {
      if (DEVANAGARI_BRAND_TERMS[core]) {
        nextCore = DEVANAGARI_BRAND_TERMS[core];
        rule = "brand-devanagari";
      } else if (mode === "hinglish" && DEVANAGARI_ENGLISH_WORDS[core]) {
        nextCore = DEVANAGARI_ENGLISH_WORDS[core];
        rule = "loanword-devanagari";
      }
    } else if (ASCII_WORD_RE.test(core)) {
      const lower = core.toLowerCase();
      const prevCore = index > 0 ? cores[index - 1].toLowerCase() : "";
      const nextRawCore =
        index + 1 < cores.length ? cores[index + 1].toLowerCase() : "";

      if (lower === "premiere" && (nextRawCore === "pro" || nextRawCore === "प्रो")) {
        if (core !== "Premiere") {
          nextCore = "Premiere";
          rule = "brand-case";
        }
      } else if (
        lower === "pro" &&
        (prevCore === "premiere" || prevCore === "प्रीमियर")
      ) {
        if (core !== "Pro") {
          nextCore = "Pro";
          rule = "brand-case";
        }
      } else if (LATIN_BRAND_CASE[lower] && core !== LATIN_BRAND_CASE[lower]) {
        // Avoid altering lowercase "ai" inside purely English prose unless it's
        // clearly tech/Hinglish context; in Hinglish/Hindi modes normalize it.
        if (mode === "hinglish" || mode === "hi" || hasHindiContext(cores, index)) {
          nextCore = LATIN_BRAND_CASE[lower];
          rule = "brand-case";
        }
      } else if (
        (mode === "hinglish" || mode === "hi") &&
        ROMAN_HINDI_TO_DEVANAGARI[lower] &&
        hasHindiContext(cores, index)
      ) {
        nextCore = ROMAN_HINDI_TO_DEVANAGARI[lower];
        rule = "roman-hindi";
      }
    }

    if (markScriptReview) {
      return word.unicodeIssue === "script-review"
        ? word
        : { ...word, unicodeIssue: "script-review" as const };
    }

    const after = `${nextLead}${nextCore}${nextTrail}`;
    if (!rule || after === word.text) return word;

    changes.push({
      id: word.id,
      before: word.text,
      after,
      rule,
    });
    // English/Romanized words written in Latin keep their native-script form for Alt+click.
    const keepsOriginal =
      (rule === "brand-devanagari" ||
        rule === "loanword-devanagari" ||
        rule === "indic-roman") &&
      !word.altText;
    return keepsOriginal ? { ...word, text: after, altText: word.text } : { ...word, text: after };
  });

  if (indicRoman) {
    return { words: normalized, changes };
  }

  // English words still in Devanagari ("ट्रांसक्रिप्ट", "वीडियोस") go to Latin
  // script by default in every Devanagari mode.
  const latin = applyLatinForEnglish(normalized);
  for (const c of latin.changes) {
    changes.push({ id: c.id, before: c.before, after: c.after, rule: "english-latin" });
  }
  return { words: latin.words, changes };
}

function parseSpeakerId(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string") {
    const m = value.match(/(\d+)$/);
    if (m) return Math.max(0, Number.parseInt(m[1], 10));
  }
  return 0;
}

/**
 * Distribute [start, end] across whitespace tokens by character length.
 * Used as a fallback when WhisperX alignment omits word timestamps (e.g.
 * numerals, symbols, or segments whose characters fell outside aligner vocab).
 */
function distributeSegmentWords(
  text: string,
  segStart: number,
  segEnd: number,
  speaker: number,
  startId: number
): Word[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const safeStart = Math.max(0, segStart);
  const safeEnd = Math.max(safeStart + 0.02 * tokens.length, segEnd);
  const span = safeEnd - safeStart;
  const totalChars =
    tokens.reduce((sum, tok) => sum + Math.max(1, tok.length), 0) ||
    tokens.length;

  let cursor = safeStart;
  return tokens.map((tok, idx) => {
    const weight = Math.max(1, tok.length);
    const dur = (span * weight) / totalChars;
    const end =
      idx === tokens.length - 1
        ? safeEnd
        : Math.min(safeEnd, Math.max(cursor + 0.02, cursor + dur));
    const check = inspectAndNormalizeText(tok);
    const word: Word = {
      id: startId + idx,
      text: check.text,
      start: cursor,
      end,
      speaker,
      deleted: false,
      ...(check.hadReplacementChar
        ? { unicodeIssue: "replacement-char" as const }
        : {}),
    };
    cursor = end;
    return word;
  });
}

/**
 * Convert raw WhisperX JSON into editor `Word[]` with guaranteed valid
 * timestamps (including fallback synthesis for unaligned segments/words),
 * then apply 1-to-1 Hinglish script normalization when appropriate.
 */
export function buildWordsFromWhisperX(
  parsed: WhisperXJsonInput,
  language: TranscriptLanguage
): { rawWords: Word[]; words: Word[]; changes: WordNormalization[] } {
  if (!parsed || !Array.isArray(parsed.segments)) {
    throw new Error("WhisperX JSON did not contain a segments array.");
  }

  const rawWords: Word[] = [];
  for (const rawSeg of parsed.segments as WhisperXSegmentInput[]) {
    if (!rawSeg || typeof rawSeg !== "object") continue;
    const segStart = Number(rawSeg.start);
    const segEnd = Number(rawSeg.end);
    const segSpeaker = parseSpeakerId(rawSeg.speaker);
    const segWords = Array.isArray(rawSeg.words)
      ? (rawSeg.words as WhisperXWordInput[])
      : [];

    if (segWords.length === 0) {
      const segText = typeof rawSeg.text === "string" ? rawSeg.text.trim() : "";
      if (
        segText &&
        Number.isFinite(segStart) &&
        Number.isFinite(segEnd) &&
        segStart >= 0 &&
        segEnd >= segStart
      ) {
        rawWords.push(
          ...distributeSegmentWords(
            segText,
            segStart,
            segEnd,
            segSpeaker,
            rawWords.length
          )
        );
      }
      continue;
    }

    // Collect segment words; interpolate any individual word missing start/end
    // (such as digits or punctuation) inside its neighbors or segment bounds.
    const validSegStart =
      Number.isFinite(segStart) && segStart >= 0 ? segStart : 0;
    const validSegEnd =
      Number.isFinite(segEnd) && segEnd > validSegStart
        ? segEnd
        : validSegStart + Math.max(0.02, segWords.length * 0.2);

    const staged = segWords
      .map((item) => {
        const rawText =
          typeof item?.word === "string"
            ? item.word
            : typeof item?.text === "string"
              ? item.text
              : "";
        const check = inspectAndNormalizeText(rawText.trim());
        const text = check.text;
        if (!text) return null;
        const start = Number(item?.start);
        const end = Number(item?.end);
        const hasTiming =
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          start >= 0 &&
          end >= start;
        return {
          text,
          unicodeIssue: check.hadReplacementChar
            ? ("replacement-char" as const)
            : undefined,
          start: hasTiming ? start : null,
          end: hasTiming ? Math.max(end, start + 0.02) : null,
          speaker:
            item?.speaker !== undefined
              ? parseSpeakerId(item.speaker)
              : segSpeaker,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    for (let i = 0; i < staged.length; i++) {
      const entry = staged[i];
      if (entry.start !== null && entry.end !== null) {
        rawWords.push({
          id: rawWords.length,
          text: entry.text,
          start: entry.start,
          end: entry.end,
          speaker: entry.speaker,
          deleted: false,
          ...(entry.unicodeIssue ? { unicodeIssue: entry.unicodeIssue } : {}),
        });
        continue;
      }
      // Interpolate a contiguous run of untimed words between timed neighbors.
      let j = i;
      while (
        j < staged.length &&
        (staged[j].start === null || staged[j].end === null)
      ) {
        j++;
      }
      const prevEnd = i > 0 ? (staged[i - 1].end ?? validSegStart) : validSegStart;
      const nextStart =
        j < staged.length ? (staged[j].start ?? validSegEnd) : validSegEnd;
      const runText = staged
        .slice(i, j)
        .map((w) => w.text)
        .join(" ");
      const filled = distributeSegmentWords(
        runText,
        prevEnd,
        Math.max(prevEnd + 0.02 * (j - i), nextStart),
        entry.speaker,
        rawWords.length
      );
      for (let k = 0; k < filled.length; k++) {
        filled[k].speaker = staged[i + k]?.speaker ?? entry.speaker;
        staged[i + k].start = filled[k].start;
        staged[i + k].end = filled[k].end;
      }
      rawWords.push(...filled);
      i = j - 1;
    }
  }

  const { words, changes } = normalizeHinglishWords(rawWords, language);
  return { rawWords, words, changes };
}
