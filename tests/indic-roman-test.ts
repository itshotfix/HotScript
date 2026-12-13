import assert from "node:assert/strict";
import {
  INDIAN_TRANSCRIPT_LANGUAGE_ORDER,
  TRANSCRIPT_LANGUAGES,
  isIndicRomanLanguage,
  resolveAsrLanguageMode,
} from "../lib/languages";
import { transliterateBrahmicToRoman } from "../lib/indicRoman";
import { buildWordsFromWhisperX } from "../lib/hinglish";
import { detectFillerCandidates } from "../lib/fillers";
import {
  createCustomFillerEntry,
  customFillerLanguageForTranscript,
  scopeMatchesTranscriptLanguage,
} from "../lib/customFillers";
import {
  buildFillerContributionIssueUrl,
  sanitizeFillerContributions,
} from "../lib/fillerContribution";
import type { Word } from "../lib/types";

// 1. Language registry & ASR base mapping
const expectedIsh = [
  ["marathish", "mr"],
  ["bengalish", "bn"],
  ["tanglish", "ta"],
  ["telugish", "te"],
  ["kannadish", "kn"],
  ["manglish", "ml"],
  ["gujaratish", "gu"],
  ["punjabish", "pa"],
  ["odish", "or"],
] as const;

for (const [ish, base] of expectedIsh) {
  assert.ok(
    INDIAN_TRANSCRIPT_LANGUAGE_ORDER.includes(ish),
    `${ish} should be listed in INDIAN_TRANSCRIPT_LANGUAGE_ORDER`
  );
  assert.equal(isIndicRomanLanguage(ish), true, `${ish} should be indic-roman`);
  assert.equal(resolveAsrLanguageMode(ish), base, `${ish} should map to ${base}`);
  assert.equal(
    TRANSCRIPT_LANGUAGES[ish].indicEngineOnly,
    TRANSCRIPT_LANGUAGES[base].indicEngineOnly,
    `${ish} indicEngineOnly should match ${base}`
  );
}

// 2. Brahmic -> Roman transliteration
assert.equal(transliterateBrahmicToRoman("అంటే", "Telugu"), "ante");
assert.equal(transliterateBrahmicToRoman("வந்து", "Tamil"), "vantu");
assert.equal(transliterateBrahmicToRoman("ನಮಸ್ಕಾರ", "Kannada"), "namaskaara");
assert.equal(transliterateBrahmicToRoman("പിന്നെ", "Malayalam"), "pinne");
assert.equal(transliterateBrahmicToRoman("মানে", "Bengali"), "maane");
assert.equal(transliterateBrahmicToRoman("એટલે", "Gujarati"), "etale");
assert.equal(transliterateBrahmicToRoman("ਮਤਲਬ", "Gurmukhi"), "matalab");
assert.equal(transliterateBrahmicToRoman("म्हणजे", "Devanagari"), "mhanaje");
assert.equal(transliterateBrahmicToRoman("ନମସ୍କାର", "Odia"), "namaskaar");

// 3. End-to-end WhisperX normalization for Telugish (Telugu + English loanword)
const telugishRes = buildWordsFromWhisperX(
  {
    segments: [
      {
        start: 0,
        end: 2,
        words: [
          { word: "అంటే", start: 0.0, end: 0.4 },
          { word: "వీడియో", start: 0.5, end: 1.0 },
          { word: "AI", start: 1.1, end: 1.5 },
        ],
      },
    ],
  },
  "telugish"
);
assert.equal(telugishRes.words[0].text, "ante");
assert.equal(telugishRes.words[0].altText, "అంటే");
assert.equal(telugishRes.words[1].text, "video");
assert.equal(telugishRes.words[1].altText, "వీడియో");
assert.equal(telugishRes.words[2].text, "AI");

// 4. Language-scoped <Lang>ish filler detection (possible only, no cross-language leak)
const teWords: Word[] = [
  { id: 0, text: "ante", start: 0, end: 0.3, speaker: 0, deleted: false },
  { id: 1, text: "video", start: 0.4, end: 0.8, speaker: 0, deleted: false },
];
const teFillers = detectFillerCandidates({
  words: teWords,
  transcriptLanguage: "telugish",
  customEntries: [],
});
assert.equal(teFillers.possibleActive.length, 1);
assert.equal(teFillers.possibleActive[0].category, "possible");
assert.equal(teFillers.possibleActive[0].text, "ante");

const enFillersOnAnte = detectFillerCandidates({
  words: teWords,
  transcriptLanguage: "en",
  customEntries: [],
});
assert.equal(enFillersOnAnte.possibleActive.length, 0, "Telugu 'ante' must not trigger in English");

// 5. Custom filler scoping across <Lang>ish <-> native base
assert.equal(customFillerLanguageForTranscript("telugish"), "telugish");
assert.equal(scopeMatchesTranscriptLanguage("telugish", "telugish"), true);
assert.equal(scopeMatchesTranscriptLanguage("telugish", "te"), true);
assert.equal(scopeMatchesTranscriptLanguage("telugish", "ta"), false);

// 6. Contribution sanitization (no PII, no duplicates, no built-in fillers)
const customValid = createCustomFillerEntry({
  expression: "kadhaa",
  language: "telugish",
  scope: "telugish",
});
const customDup = createCustomFillerEntry({
  expression: "kadhaa",
  language: "telugish",
  scope: "telugish",
});
const customBuiltin = createCustomFillerEntry({
  expression: "ante",
  language: "telugish",
  scope: "telugish",
});
const customPii = createCustomFillerEntry({
  expression: "test@example.com",
  language: "en",
  scope: "en",
});
const sanitized = sanitizeFillerContributions([customValid, customDup, customBuiltin, customPii]);
assert.equal(sanitized.length, 1);
assert.equal(sanitized[0].expression, "kadhaa");
assert.equal(sanitized[0].language, "telugish");
const issueUrl = buildFillerContributionIssueUrl(sanitized);
assert.ok(issueUrl.url.includes("template=filler_submission.yml"));
assert.ok(issueUrl.url.includes("kadhaa"));
assert.equal(issueUrl.count, 1);

// 7. Starter markers match HotScript's own transliteration, and stay in their language
function possibleFor(
  text: string,
  lang: Parameters<typeof detectFillerCandidates>[0]["transcriptLanguage"]
) {
  return detectFillerCandidates({
    words: [{ id: 0, text, start: 0, end: 0.3, speaker: 0, deleted: false }],
    transcriptLanguage: lang,
    customEntries: [],
  }).possibleActive.length;
}
assert.equal(
  possibleFor(transliterateBrahmicToRoman("வந்து", "Tamil"), "tanglish"),
  1,
  "romanized வந்து"
);
assert.equal(
  possibleFor(transliterateBrahmicToRoman("মানে", "Bengali"), "bengalish"),
  1,
  "romanized মানে"
);
assert.equal(
  possibleFor(transliterateBrahmicToRoman("म्हणजे", "Devanagari"), "marathish"),
  1,
  "romanized म्हणजे"
);
assert.equal(possibleFor("vandhu", "tanglish"), 1, "colloquial vandhu");
assert.equal(possibleFor("sari", "kannadish"), 1, "Kannada ಸರಿ romanizes to sari too");
assert.equal(possibleFor("sari", "tanglish"), 1);
assert.equal(possibleFor("mane", "kannadish"), 0, "Bengali 'mane' must not fire in Kannadish");
assert.equal(
  possibleFor("ante", "auto"),
  0,
  "Telugu 'ante' must not fire in auto (Spanish 'ante')"
);
assert.equal(possibleFor("alle", "auto"), 0);
assert.equal(possibleFor("ante", "te"), 0, "Roman markers only fire in the <Lang>ish mode");
assert.equal(possibleFor("matlab", "hinglish"), 1, "Hinglish markers unchanged");

console.log("ALL INDIC ROMAN & CONTRIBUTION TESTS PASSED");
