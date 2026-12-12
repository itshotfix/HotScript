/**
 * Indian languages in their own scripts (Bengali, Tamil, Telugu, Kannada,
 * Malayalam, Gujarati, Punjabi, Assamese): script folding, filler tiers,
 * per-language word lists and language registry consistency.
 *
 * Run: npx tsx tests/indic-languages-test.ts
 */
import {
  brahmicToDevanagari,
  detectIndicScript,
  foldIndicUnicode,
  INDIC_SCRIPT_BLOCKS,
} from "../lib/indicScripts";
import {
  canonicalizePhoneticToken,
  getDuplicateLanguageProfile,
  tokensRoughlyEqual,
} from "../lib/scriptEquivalence";
import { isBuiltinConfirmedFiller, detectFillerCandidates } from "../lib/fillers";
import { BUILTIN_LEXICON } from "../lib/lexicon";
import {
  customFillerLanguageForTranscript,
  defaultLearnScopeForLanguage,
  scopeMatchesTranscriptLanguage,
} from "../lib/customFillers";
import { TRANSCRIPT_LANGUAGES, INDIAN_TRANSCRIPT_LANGUAGE_ORDER } from "../lib/languages";
import type { Word } from "../lib/types";

let failures = 0;
function check(cond: boolean, name: string) {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}`);
  if (!cond) failures++;
}

// ---- Script detection and folding ------------------------------------------
check(detectIndicScript("தமிழ்") === "Tamil", "detects Tamil");
check(detectIndicScript("video ਪੰਜਾਬੀ") === "Gurmukhi", "detects Gurmukhi after Latin");
check(detectIndicScript("hello") === null, "no Indic script in Latin");
check(brahmicToDevanagari("নমস্কার") === "नमस्कार", "Bengali folds onto Devanagari by offset");
check(brahmicToDevanagari("নমস্কার") === brahmicToDevanagari("ନମସ୍କାର"), "Bengali and Odia fold to the same letters");
check(brahmicToDevanagari("೧೨೩") === "123", "native digits become ASCII");
check(brahmicToDevanagari("ৰ") === "र" && brahmicToDevanagari("ৱ") === "व", "Assamese ra / wa");
check(brahmicToDevanagari("ೞ") === "ळ", "Kannada llla is not folded onto Devanagari fa");
check(
  foldIndicUnicode("എല്ലാവർക്കും") === foldIndicUnicode("എല്ലാവര്‍ക്കും"),
  "Malayalam atomic chillu = virama + ZWJ spelling"
);
check(foldIndicUnicode("കൌ") === foldIndicUnicode("കൗ"), "Malayalam old and new AU signs match");
check(foldIndicUnicode("ఛానెల్‌కి") === "ఛానెల్కి", "ZWNJ ignored for comparison");
check(foldIndicUnicode("উৎসব") === foldIndicUnicode("উত্সব"), "Bengali khanda ta = ta + virama");

// ---- Phonetic keys ------------------------------------------------------------
check(canonicalizePhoneticToken("नमस्ते") === canonicalizePhoneticToken("નમસ્તે"), "Gujarati and Hindi spellings share a key");
check(canonicalizePhoneticToken("வீடியோ") !== "", "Tamil gets a phonetic key");
check(!/[^\u0000-ɏ]/.test(canonicalizePhoneticToken("ನಿಮಗೆ")), "Kannada key is fully phonetic");
check(!tokensRoughlyEqual("idanu", "adanu"), "this/that (Dravidian i-/a- prefix) are different words");
check(!tokensRoughlyEqual("iska", "uska"), "Hindi iska/uska are different words");
check(tokensRoughlyEqual("dikhaunga", "dikhaonga"), "spelling variants still match");

// ---- Duplicate-take word lists -----------------------------------------------
for (const lang of ["bn", "ta", "te", "kn", "ml", "gu", "pa", "as", "or"] as const) {
  const p = getDuplicateLanguageProfile(lang);
  check(p.stopwords.size > 40 && p.clauseJoiners.size > 10 && p.correctionMarkers.size > 15, `${lang} has its own word lists`);
  // Hindi function words must not leak in: "ka"/"ki"/"ke" are content words elsewhere.
  check(!p.stopwords.has("kar") && !p.stopwords.has("raha"), `${lang} does not use Hindi stopwords`);
}

// ---- Fillers: hums auto, discourse words review only --------------------------
for (const hum of ["ମ୍ମ୍", "ம்ம்", "ம்", "హ్మ్", "উম্ম", "ಮ್ಮ್", "ഹ്മ്മ്", "[hmm]"]) {
  check(isBuiltinConfirmedFiller(hum), `"${hum}" is a confirmed hesitation`);
}
for (const word of ["மானே", "வந்து", "মানে", "అంటే", "അതായത്", "ਮਤਲਬ", "நன்றி", "ಮನೆ", "മമ്മി", "ഉം"]) {
  check(!isBuiltinConfirmedFiller(word), `"${word}" is never auto-cut`);
}
const words: Word[] = ["இது", "வந்து", "ரொம்ப", "நல்லா", "இருக்கு", "ம்ம்"].map((text, i) => ({
  id: i, text, start: i, end: i + 0.5, speaker: 0, deleted: false,
}));
const det = detectFillerCandidates({ words, transcriptLanguage: "ta", customEntries: [] });
const byWord = new Map(det.candidates.flatMap((c) => c.wordIds.map((id) => [id, c.category] as const)));
check(byWord.get(1) === "possible", "Tamil வந்து goes to review");
check(byWord.get(5) === "confirmed", "Tamil ம்ம் is removed automatically");
check(!byWord.has(2), "Tamil content word untouched");

// Every starter entry is written in one script (catches typos across blocks).
for (const e of BUILTIN_LEXICON.filter((x) => x.script === "Indic")) {
  const blocks = new Set(Array.from(e.expression).filter((ch) => /\p{L}/u.test(ch)).map((ch) => ch.codePointAt(0)! >> 7));
  check(blocks.size === 1 && e.confidence === "possible" && e.reviewed === false, `starter filler "${e.expression}" is single-script, review-only, unreviewed`);
}

// ---- Personal dictionary scopes ------------------------------------------------
check(customFillerLanguageForTranscript("ta") === "ta", "Tamil transcripts learn Tamil fillers");
check(defaultLearnScopeForLanguage("as") === "as", "Assamese learn scope");
check(defaultLearnScopeForLanguage("or") === "or", "Odia learn scope");
check(scopeMatchesTranscriptLanguage("bn", "bn") && !scopeMatchesTranscriptLanguage("bn", "as"), "Bengali rules stay out of Assamese");
check(customFillerLanguageForTranscript("es") === "other", "European languages unchanged");

// ---- Registry ------------------------------------------------------------------
for (const id of INDIAN_TRANSCRIPT_LANGUAGE_ORDER) {
  const info = TRANSCRIPT_LANGUAGES[id];
  if (info.scriptPolicy !== "indic-native") continue;
  check(!!info.script && info.beta === true, `${id} names its script and is Beta`);
  const base = INDIC_SCRIPT_BLOCKS[info.script!];
  const glyphCp = info.glyph.codePointAt(0)!;
  check(glyphCp >= base && glyphCp < base + 0x80, `${id} glyph is in its own script`);
  check(detectIndicScript(info.nativeLabel) === info.script, `${id} native label is in its own script`);
}

if (failures) {
  console.error(`${failures} Indian-language check(s) failed`);
  process.exit(1);
}
console.log("ALL INDIAN LANGUAGE TESTS PASSED");
