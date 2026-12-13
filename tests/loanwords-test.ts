/**
 * English words in Latin script inside Devanagari transcripts, and
 * Alt+click script switching.
 *
 * Run: npx tsx tests/loanwords-test.ts
 */
import { normalizeHinglishWords } from "../lib/hinglish";
import {
  applyLatinForEnglish,
  devanagariFor,
  HINDI_PROTECTED,
  loanwordEntries,
  lookupLoanword,
  otherScriptText,
  romanizeDevanagari,
} from "../lib/loanwords";
import { useEditorStore } from "../lib/store";
import type { Word } from "../lib/types";

let failures = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log(`PASS: ${msg}`);
  else {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}

const words = (text: string): Word[] =>
  text.split(" ").map((t, i) => ({
    id: i,
    text: t,
    start: i * 0.4,
    end: i * 0.4 + 0.3,
    speaker: 0,
    deleted: false,
  }));
const join = (ws: Word[]) => ws.map((w) => w.text).join(" ");

// --- Dictionary safety --------------------------------------------------
const dead = loanwordEntries().filter((e) => HINDI_PROTECTED.has(e.key));
check(
  dead.length === 0,
  `no loanword spells a protected Hindi word (${dead.map((d) => d.english).join(", ")})`
);

const hindi =
  "है हैं मैं में बस कम सर सो लो गोल पेड़ पेड बात बातें लोग दिन रात काम नाम घर पैसे दोस्तों देखो रहे करते जाते सकते गाय मेल कार".split(
    " "
  );
const converted = hindi.filter((w) => lookupLoanword(w) !== null);
check(converted.length === 0, `common Hindi words stay Hindi (${converted.join(" ")})`);

// --- The screenshot's words ----------------------------------------------
const pairs: Array<[string, string]> = [
  ["ट्रांस्क्रिप्ट", "transcript"],
  ["ट्रांसक्रिप्ट", "transcript"],
  ["वीडियोस", "videos"],
  ["वीडियोज़", "videos"],
  ["विडियो", "video"],
  ["क्लिप्स", "clips"],
  ["शूटिंग", "shooting"],
  ["कटिंग", "cutting"],
  ["इम्पोर्ट", "import"],
  ["डुप्लिकेट", "duplicate"],
  ["फॉलोअर्स", "followers"],
  ["यूट्यूब", "YouTube"],
];
for (const [dev, en] of pairs)
  check(lookupLoanword(dev) === en, `${dev} → ${en} (got ${lookupLoanword(dev)})`);

// --- Whole-transcript pass ------------------------------------------------
const src = words("आज मैं अपने वीडियोस का ट्रांस्क्रिप्ट, बस एक टूल से बनाऊंगा।");
const out = applyLatinForEnglish(src);
check(
  join(out.words) === "आज मैं अपने videos का transcript, बस एक tool से बनाऊंगा।",
  `sentence: ${join(out.words)}`
);
check(
  out.words.every((w, i) => w.id === src[i].id && w.start === src[i].start && w.end === src[i].end),
  "ids and timings unchanged"
);
check(
  out.words[3].altText === "वीडियोस" && out.words[5].altText === "ट्रांस्क्रिप्ट,",
  "Devanagari kept in altText (with punctuation)"
);
check(out.words[0].altText === undefined, "untouched words get no altText");

// The speaker's own Latin spelling teaches the rest of the transcript.
const own = applyLatinForEnglish(words("मेरा app Rescript है और रिस्क्रिप्ट बहुत अच्छा है"));
check(own.words[5].text === "Rescript", `same-transcript English word (${own.words[5].text})`);
const ownHindi = applyLatinForEnglish(words("Doston दोस्तों आज"));
check(
  ownHindi.words[1].text === "दोस्तों",
  "a protected Hindi word never follows a Latin look-alike"
);

// Applied in every Devanagari mode, not in English.
check(
  join(normalizeHinglishWords(words("ये वीडियो देखो"), "hi").words) === "ये video देखो",
  "Hindi mode writes English in Latin"
);
check(
  join(normalizeHinglishWords(words("ये वीडियो देखो"), "mr").words) === "ये video देखो",
  "Marathi mode too"
);
check(
  join(normalizeHinglishWords(words("ये वीडियो देखो"), "en").words) === "ये वीडियो देखो",
  "English mode leaves Devanagari alone"
);
const brand = normalizeHinglishWords(words("मेरा यूट्यूब चैनल"), "hinglish").words;
check(
  brand[1].text === "YouTube" && brand[1].altText === "यूट्यूब",
  "existing brand rule keeps altText"
);

// --- Switching by hand ---------------------------------------------------
check(
  otherScriptText({ text: "video", altText: "वीडियो" }) === "वीडियो",
  "altText switches back exactly"
);
check(
  otherScriptText({ text: "transcript," }) === "ट्रांसक्रिप्ट,",
  "Latin English → its Devanagari spelling, punctuation kept"
);
check(otherScriptText({ text: "करना" }) === "karna", "Hindi → readable Roman Hindi");
check(
  romanizeDevanagari("समझ") === "samajh" && romanizeDevanagari("देखना") === "dekhna",
  "schwa deletion"
);
check(
  romanizeDevanagari("नहीं") === "nahi" && romanizeDevanagari("अच्छा") === "accha",
  "common words read naturally"
);
check(
  devanagariFor("videos") === "वीडियोज़" && devanagariFor("clips") === "क्लिप्स",
  "plurals to Devanagari"
);

// --- Store: Alt+click, selection, undo -----------------------------------
const store = useEditorStore.getState();
store.reset();
useEditorStore.setState({ words: out.words, duration: 10, status: "ready" });
useEditorStore.getState().toggleWordScript([3]);
check(
  useEditorStore.getState().words[3].text === "वीडियोस",
  "Alt+click on one word restores its Devanagari"
);
check(
  useEditorStore.getState().words[3].altText === "videos",
  "…and keeps the Latin form to switch back"
);
useEditorStore.getState().toggleWordScript([3]);
check(useEditorStore.getState().words[3].text === "videos", "Alt+click again switches back");
// Selection: clicking an English word sends the whole selection to Devanagari.
useEditorStore.getState().toggleWordScript([2, 3, 4, 5], 3);
const sel = useEditorStore
  .getState()
  .words.slice(2, 6)
  .map((w) => w.text)
  .join(" ");
check(sel === "अपने वीडियोस का ट्रांस्क्रिप्ट,", `selection goes to one script (${sel})`);
useEditorStore.getState().undo();
check(
  join(useEditorStore.getState().words) === join(out.words),
  "undo restores the selection in one step"
);

if (failures) {
  console.error(`\n${failures} loanword test(s) failed`);
  process.exit(1);
}
console.log("\nAll loanword tests passed!");
