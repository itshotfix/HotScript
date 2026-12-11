/**
 * Unicode integrity & regression test suite for Devanagari / Hinglish / Latin
 * text through WhisperX -> API -> Store -> Transcript rendering.
 *
 * Run: npx tsx tests/unicode-test.ts
 */

import fs from "node:fs";
import path from "node:path";
import { buildWordsFromWhisperX, normalizeHinglishWords } from "../lib/hinglish";
import {
  hasReplacementChar,
  inspectAndNormalizeText,
  isProbableMojibake,
  normalizeUnicodeNFC,
  recoverMojibake,
} from "../lib/unicode";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

// 1. Valid Hindi text, matras, nukta, virama, ZWJ, ZWNJ preserved identically
{
  const samples = [
    "तो आज हम AI की मदद से एक नया प्रोजेक्ट बनाने वाले हैं।",
    "ज़रूरत, फ़ैसला, ज़िंदगी, अंग्रेज़ी, न्यूज़", // nukta (U+093C)
    "प्रोजेक्ट, स्क्रिप्ट, क्रिएटर, राष्ट्र", // virama / halant conjuncts (U+094D)
    "श्री\u200Dगणेश र\u200D्य र\u200C्य", // ZWJ (U+200D) and ZWNJ (U+200C)
    "हूँ आँखें चाँद मैं-मैं", // candrabindu, anusvara, matras
  ];
  for (const s of samples) {
    const res = inspectAndNormalizeText(s);
    assert(res.text === s.normalize("NFC"), `Preserved NFC mismatch for "${s}"`);
    assert(!res.hadReplacementChar, `Unexpected replacement flag for "${s}"`);
    assert(!res.needsCorrection, `Unexpected correction flag for "${s}"`);
  }
  // Ensure ZWJ & ZWNJ survive without stripping
  const zwj = "क\u094D\u200Dष";
  const zwnj = "क\u094D\u200Cष";
  assert(normalizeUnicodeNFC(zwj).includes("\u200D"), "ZWJ must be preserved");
  assert(normalizeUnicodeNFC(zwnj).includes("\u200C"), "ZWNJ must be preserved");
  console.log("Unicode 1 (Devanagari, matras, nukta, virama, ZWJ/ZWNJ): ok");
}

// 2. NFD -> NFC normalization (decomposed nukta/candrabindu/vowel signs)
{
  const nfdDecomposed = "\u0915\u093C\u093F"; // क़ि decomposed
  const nfc = normalizeUnicodeNFC(nfdDecomposed);
  assert(nfc === nfdDecomposed.normalize("NFC"), "NFD->NFC matches canonical NFC");
  const candra = "\u0939\u0942\u0901"; // हूँ
  assert(normalizeUnicodeNFC(candra.normalize("NFD")) === candra.normalize("NFC"), "Candra NFD->NFC");
  console.log("Unicode 2 (NFC/NFD normalization): ok");
}

// 3. U+FFFD detection & flagging (never silently rewritten)
{
  const damaged = "पू\uFFFD";
  assert(hasReplacementChar(damaged), "hasReplacementChar detects U+FFFD");
  const inspected = inspectAndNormalizeText(damaged);
  assert(inspected.hadReplacementChar, "inspectAndNormalizeText sets hadReplacementChar");
  assert(inspected.needsCorrection, "inspectAndNormalizeText sets needsCorrection");
  assert(inspected.text === damaged, "Damaged U+FFFD text is preserved verbatim for manual review");

  // Pipeline integration via buildWordsFromWhisperX
  const built = buildWordsFromWhisperX(
    {
      language: "hi",
      segments: [
        {
          start: 1.0,
          end: 2.5,
          text: "अगर पू\uFFFD तो",
          words: [
            { word: "अगर", start: 1.0, end: 1.4 },
            { word: "पू\uFFFD", start: 1.45, end: 1.9 },
            { word: "तो", start: 2.0, end: 2.4 },
          ],
        },
      ],
    },
    "hinglish"
  );
  assert(built.words.length === 3, "Word count preserved on U+FFFD");
  assert(
    built.words[1].unicodeIssue === "replacement-char" &&
      built.words[1].text === "पू\uFFFD",
    "Damaged word flagged with unicodeIssue='replacement-char' and timestamps preserved"
  );
  assert(built.words[0].unicodeIssue === undefined, "Clean words have no unicodeIssue");
  assert(
    built.words[1].start === 1.45 && built.words[1].end === 1.9,
    "Damaged word preserves exact WhisperX timestamps"
  );
  console.log("Unicode 3 (U+FFFD detection & review flagging): ok");
}

// 4. UTF-8-as-Latin1 / Windows-1252 mojibake recovery
{
  const original = "artist को लगने";
  const utf8Bytes = Buffer.from(original, "utf8");
  const latin1Mojibake = Array.from(utf8Bytes, (b) => String.fromCharCode(b)).join("");
  assert(isProbableMojibake(latin1Mojibake), "Detects UTF-8-as-Latin1 mojibake");
  const recovered = recoverMojibake(latin1Mojibake);
  assert(
    recovered.recovered && recovered.text === original,
    `Expected lossless recovery "${original}", got "${recovered.text}"`
  );

  // Clean English text must NOT be altered
  const english = "Spotify artist wrapped is here.";
  assert(!isProbableMojibake(english), "Clean English is not flagged as mojibake");
  assert(recoverMojibake(english).text === english, "Clean English untouched");
  console.log("Unicode 4 (Mojibake detection & lossless recovery): ok");
}

// 5. UTF-8 JSON round-trip & Mixed Latin + Devanagari script preservation
{
  const mixed = "तो, आज हम 2026 में ज़बरदस्त AI project बनाएंगे—एकदम क़ानूनी तरीके से।";
  const serialized = JSON.stringify({ text: mixed });
  const roundTripped = JSON.parse(serialized) as { text: string };
  const norm = normalizeHinglishWords(
    [{ id: 0, text: roundTripped.text, start: 0.1, end: 1.0, speaker: 0, deleted: false }],
    "hinglish"
  );
  assert(
    Buffer.from(norm.words[0].text, "utf8").toString("utf8") === mixed,
    "UTF-8 JSON round-trip preserves exact mixed Hindi/English text"
  );
  console.log("Unicode 5 (UTF-8 JSON round-trip & mixed script): ok");
}

// 6. Browser Devanagari font fallback & Python decoder guard invariants
{
  const css = fs.readFileSync(path.join(process.cwd(), "app", "globals.css"), "utf8");
  assert(
    css.includes("Noto Sans Devanagari") && css.includes("Nirmala UI"),
    "globals.css must declare explicit Devanagari font fallbacks"
  );
  const py = fs.readFileSync(
    path.join(process.cwd(), "scripts", "whisperx_transcribe.py"),
    "utf8"
  );
  assert(
    py.includes("decode_clean_tokens") &&
      py.includes("install_utf8_safe_decoder") &&
      py.includes("ensure_ascii=False"),
    "whisperx_transcribe.py must include UTF-8 tail guard and UTF-8 JSON output"
  );
  console.log("Unicode 6 (CSS font fallback & Python BPE decoder guard): ok");
}

console.log("ALL UNICODE TESTS PASSED");
