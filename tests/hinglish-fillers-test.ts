/**
 * Comprehensive Hinglish / Hindi / English filler-word intelligence,
 * two-category classification (Confirmed vs Possible), repetitions/false starts,
 * custom dictionary learning & scope, WhisperX VAD omission recovery,
 * editor undo/redo/timeline/export integration, and evaluation metrics suite.
 *
 * Run: npx tsx tests/hinglish-fillers-test.ts
 */

import fs from "node:fs";
import path from "node:path";
import {
  addCustomFiller,
  loadCustomFillers,
  removeCustomFiller,
  resetCustomFillersForTest,
  updateCustomFiller,
} from "../lib/customFillers";
import { findUncoveredSpeechCandidates, speechFramesFromSegments } from "../lib/disfluencies";
import { getCutRanges, getKeepRanges, originalToEdited } from "../lib/edits";
import {
  detectFillerCandidates,
  findDeletedFillerWordIds,
  findFillerReviewCandidates,
  findFillerWordIds,
  isFillerWord,
  normalizeFillerToken,
} from "../lib/fillers";
import { serializeTranscript } from "../lib/serializeTranscript";
import { useEditorStore } from "../lib/store";
import type { Word } from "../lib/types";
import { VAD_SAMPLE_RATE } from "../lib/vad";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

function wordsFromList(tokens: string[], startAt = 0.5, step = 0.45, dur = 0.3): Word[] {
  return tokens.map((text, idx) => ({
    id: idx,
    text,
    start: Number((startAt + idx * step).toFixed(3)),
    end: Number((startAt + idx * step + dur).toFixed(3)),
    speaker: 0,
    deleted: false,
  }));
}

function wordsFromSentence(sentence: string, startAt = 0.5, step = 0.45): Word[] {
  return wordsFromList(sentence.split(/\s+/).filter(Boolean), startAt, step);
}

// Always isolate global custom filler store during test execution
resetCustomFillersForTest([]);

// ---------------------------------------------------------------------------
// Test A: High-confidence Devanagari fillers & punctuation variants
// ---------------------------------------------------------------------------
{
  const positives = [
    "अं",
    "अं।",
    "अँ",
    "उम्",
    "उम",
    "उम्म",
    "उम्म,",
    "उम्...",
    "उम्म्म",
    "अम्म",
    "अम्म्म",
    "उह",
    "उह,",
    "अह",
    "हम्म",
    "हम्",
    "हम्म्म,",
    "ह्म्म",
    "हं",
    "आह",
    "हुं",
    "उहं",
    "एर्म",
    "मम्",
    "\u200Bउम्म\u200B",
  ];
  for (const tok of positives) {
    assert(isFillerWord(tok), `Test A expected Devanagari filler match for "${tok}"`);
  }
  const decomposed = "अं".normalize("NFD");
  assert(
    isFillerWord(decomposed),
    `Test A expected NFD-normalized filler match for "${decomposed}"`
  );
  console.log("Test A (High-confidence Devanagari fillers): ok");
}

// ---------------------------------------------------------------------------
// Test B: Roman Hinglish & English high-confidence fillers & elongations
// ---------------------------------------------------------------------------
{
  const positives = [
    "um",
    "umm",
    "ummm",
    "uh",
    "uhh",
    "uhm",
    "hmm",
    "hmmm",
    "hm",
    "erm",
    "er",
    "ah",
    "ahh",
    "um,",
    "uh.",
    "hmm,",
    "ummmm",
    "uhhhh",
    "ummm...",
    "mm-hmm",
    "uh-huh",
  ];
  for (const tok of positives) {
    assert(isFillerWord(tok), `Test B expected Roman filler match for "${tok}"`);
  }
  console.log("Test B (Roman Hinglish fillers): ok");
}

// ---------------------------------------------------------------------------
// Test C: Realistic Hinglish mixed sentences (Confirmed vs Possible separation)
// ---------------------------------------------------------------------------
{
  const c1 = wordsFromSentence("तो, उम्म, guys, आज हम एक नया AI tool बनाने वाले हैं।");
  const c1Det = detectFillerCandidates({ words: c1, transcriptLanguage: "hinglish" });
  assert(
    c1Det.confirmedActive.length === 1 && c1Det.confirmedActive[0].text === "उम्म,",
    `C1 confirmed expected [उम्म,], got ${c1Det.confirmedActive.map((c) => c.text)}`
  );
  assert(
    c1Det.possibleActive.some((c) => c.text === "तो," && c.source === "contextual"),
    "C1 expected 'तो,' as Possible only"
  );
  assert(
    !c1Det.confirmedActive.some((c) => ["तो,", "हम", "guys,", "AI", "tool"].includes(c.text)),
    "C1 must never mark तो/हम/guys/AI/tool as Confirmed"
  );

  const c2 = wordsFromSentence("मैंने, मतलब, इस video को Premiere Pro में edit किया।");
  const c2Det = detectFillerCandidates({ words: c2, transcriptLanguage: "hinglish" });
  assert(c2Det.confirmedActive.length === 0, "C2 must have 0 Confirmed fillers");
  assert(
    c2Det.possibleActive.length === 1 && c2Det.possibleActive[0].text === "मतलब,",
    "C2 expected 'मतलब,' as Possible"
  );

  const c3 = wordsFromSentence("हम्म, okay, let's start.");
  const c3Det = detectFillerCandidates({ words: c3, transcriptLanguage: "hinglish" });
  assert(
    c3Det.confirmedActive.length === 1 && c3Det.confirmedActive[0].text === "हम्म,",
    "C3 expected [हम्म,] Confirmed"
  );
  assert(
    c3Det.possibleActive.some((c) => c.text === "okay,"),
    "C3 expected 'okay,' as Possible"
  );

  const c4 = wordsFromSentence("अच्छा, तो आज हम एक नया प्रोजेक्ट बना रहे हैं।");
  const c4Det = detectFillerCandidates({ words: c4, transcriptLanguage: "hinglish" });
  assert(c4Det.confirmedActive.length === 0, "C4 must have 0 Confirmed");
  const c4PossTexts = c4Det.possibleActive.map((c) => c.text);
  assert(
    c4PossTexts.includes("अच्छा,") && c4PossTexts.includes("तो"),
    `C4 expected अच्छा, and तो in Possible, got ${c4PossTexts.join(", ")}`
  );
  assert(!c4PossTexts.includes("हम"), "C4 must NEVER flag pronoun 'हम'");

  // Contextual expressions listed in Section 14
  const contextualAll = wordsFromSentence(
    "मतलब यानी अच्छा ठीक यार हाँ ना तो देखो सुनो वैसे basically actually like you know I mean okay right"
  );
  assert(
    findFillerWordIds(contextualAll).length === 0,
    "None of Section 14 contextual expressions may ever be Confirmed by default"
  );
  const contextualDet = detectFillerCandidates({
    words: contextualAll,
    transcriptLanguage: "hinglish",
  });
  assert(
    contextualDet.possibleActive.length >= 16,
    `Expected contextual expressions in Possible, got ${contextualDet.possibleActive.length}`
  );
  console.log("Test C (Hinglish sentences & contextual expressions): ok");
}

// ---------------------------------------------------------------------------
// Test D: Normalization preserves ZWJ/ZWNJ & meaning protection
// ---------------------------------------------------------------------------
{
  assert(normalizeFillerToken("") === "", "empty token normalizes to empty");
  assert(normalizeFillerToken("   ,।…  ") === "", "punctuation-only token normalizes to empty");
  assert(!isFillerWord(""), "empty string is not a filler");
  assert(!isFillerWord("।"), "danda alone is not a filler");
  assert(
    normalizeFillerToken("“उम्म्...”") === "उम्म्",
    `expected quote/ellipsis stripped "उम्म्", got "${normalizeFillerToken("“उम्म्...”")}"`
  );
  const meaningful = [
    "हम",
    "हमें",
    "हमारा",
    "हूँ",
    "हूं",
    "तो",
    "हाँ",
    "हां",
    "अच्छा",
    "मतलब",
    "यार",
    "बस",
    "वो",
    "देखो",
    "सुनो",
    "वैसे",
    "ठीक",
    "यानी",
    "ना",
    "to",
    "is",
    "in",
    "on",
    "so",
    "well",
    "like",
    "actually",
    "basically",
    "right",
    "okay",
    "ok",
  ];
  for (const tok of meaningful) {
    assert(!isFillerWord(tok), `Test D meaning protection failed: "${tok}" was marked Confirmed`);
  }
  console.log("Test D (Normalization & meaning protection): ok");
}

// ---------------------------------------------------------------------------
// Test E: Repetitions, false starts, prolongations & Hindi lexical reduplication safety
// ---------------------------------------------------------------------------
{
  const repWords = wordsFromSentence(
    "मैं मैं वो-वो ये-ये जी-जी नहीं-नहीं मैं-मैं जा— बिल्- अच्छ्छ्छा धीरे धीरे अलग-अलग साथ साथ"
  );
  const det = detectFillerCandidates({
    words: repWords,
    transcriptLanguage: "hinglish",
  });
  assert(det.confirmedActive.length === 0, "Repetitions/false starts must not auto-confirm");
  const texts = det.possibleActive.map((c) => `${c.source}:${c.text}`);
  assert(
    texts.includes("repetition:मैं") &&
      texts.includes("repetition:वो-वो") &&
      texts.includes("repetition:ये-ये") &&
      texts.includes("repetition:जी-जी") &&
      texts.includes("repetition:नहीं-नहीं") &&
      texts.includes("repetition:मैं-मैं"),
    `Test E expected stutter repetitions detected, got ${texts.join(", ")}`
  );
  assert(
    texts.includes("false-start:जा—") && texts.includes("false-start:बिल्-"),
    `Test E expected false starts detected, got ${texts.join(", ")}`
  );
  assert(
    texts.includes("prolongation:अच्छ्छ्छा"),
    `Test E expected textual prolongation detected, got ${texts.join(", ")}`
  );
  assert(
    !det.possibleActive.some((c) => ["धीरे", "अलग-अलग", "साथ"].includes(c.text)),
    `Test E must protect Hindi lexical reduplications (धीरे धीरे, अलग-अलग, साथ साथ)`
  );

  // Repeated 2-word phrase ("मैंने content मैंने content सीखा")
  const phraseRep = wordsFromSentence("मैंने content मैंने content सीखा।");
  const phraseDet = detectFillerCandidates({
    words: phraseRep,
    transcriptLanguage: "hinglish",
  });
  assert(
    phraseDet.possibleActive.some((c) => c.source === "repetition" && c.text === "मैंने content"),
    "Test E expected consecutive 2-word phrase repetition detected"
  );
  console.log("Test E (Repetitions, false starts & reduplication protection): ok");
}

// ---------------------------------------------------------------------------
// Test F: Personal custom dictionary, Click-to-Teach, language scopes & CRUD
// ---------------------------------------------------------------------------
{
  resetCustomFillersForTest([]);
  const sent = wordsFromSentence("मैंने basically ये नया project you know बनाया है।");

  // Before teaching: "basically" and "you know" are Possible
  const before = detectFillerCandidates({ words: sent, transcriptLanguage: "hinglish" });
  assert(before.confirmedActive.length === 0, "Before teach: 0 Confirmed");
  assert(
    before.possibleActive.some((c) => c.text === "basically") &&
      before.possibleActive.some((c) => c.text === "you know"),
    "Before teach: basically & you know are Possible"
  );

  // Add custom multi-word & single-word entries scoped strictly to "hinglish"
  const added1 = addCustomFiller({
    expression: "basically",
    language: "hinglish",
    scope: "hinglish",
    source: "learned",
  });
  const added2 = addCustomFiller({
    expression: "you know",
    language: "hinglish",
    scope: "hinglish",
    source: "user",
  });

  // In Hinglish mode -> both promote to Confirmed!
  const afterHinglish = detectFillerCandidates({
    words: sent,
    transcriptLanguage: "hinglish",
  });
  assert(
    afterHinglish.confirmedActive.some((c) => c.text === "basically" && c.learned) &&
      afterHinglish.confirmedActive.some((c) => c.text === "you know" && c.wordIds.length === 2),
    "Test F: learned single word & custom phrase promote to Confirmed in Hinglish"
  );
  // Overlap rule: promoted entries must NOT also duplicate inside Possible!
  assert(
    !afterHinglish.possibleActive.some((c) => c.text === "basically" || c.text === "you know"),
    "Test F: promoted Confirmed entries must not remain duplicated in Possible"
  );

  // In Hindi ("hi") mode -> "hinglish"-scoped "मतलब" or "basically" stays Possible (scope isolation!)
  const inHindi = detectFillerCandidates({
    words: sent,
    transcriptLanguage: "hi",
  });
  assert(
    inHindi.confirmedActive.length === 0,
    "Test F: Hinglish-scoped entries must NOT auto-confirm in Hindi ('hi') recordings"
  );

  // Substring protection: "basic" must not match "basically", and custom "तो" must not match "तोड़ा"
  addCustomFiller({
    expression: "तो",
    language: "hinglish",
    scope: "hinglish",
    source: "learned",
  });
  const subTest = wordsFromSentence("उसने खिलौना तोड़ा तो मुझे लगा");
  const subDet = detectFillerCandidates({ words: subTest, transcriptLanguage: "hinglish" });
  assert(
    subDet.confirmedActive.length === 1 && subDet.confirmedActive[0].text === "तो",
    "Test F: exact token boundary must match 'तो' without matching 'तोड़ा'"
  );

  // Edit, toggle disable, and delete custom entry
  updateCustomFiller(added1.id, { enabled: false });
  const afterDisable = detectFillerCandidates({ words: sent, transcriptLanguage: "hinglish" });
  assert(
    !afterDisable.confirmedActive.some((c) => c.text === "basically"),
    "Disabled custom filler stops matching"
  );
  assert(removeCustomFiller(added1.id) && removeCustomFiller(added2.id), "Removed custom entries");

  resetCustomFillersForTest([]);
  console.log("Test F (Custom dictionary, scopes & Click-to-Teach): ok");
}

// ---------------------------------------------------------------------------
// Test G: WhisperX VAD omission + Store bulk Confirmed/Possible removal & restore isolation
// ---------------------------------------------------------------------------
{
  resetCustomFillersForTest([]);
  const store = useEditorStore.getState();
  store.reset();
  useEditorStore.setState({ duration: 5.0, status: "ready" });

  const words: Word[] = [
    { id: 0, text: "तो,", start: 0.2, end: 0.5, speaker: 0, deleted: false },
    { id: 1, text: "उम्म,", start: 0.6, end: 0.9, speaker: 0, deleted: false },
    { id: 2, text: "आज", start: 1.0, end: 1.4, speaker: 0, deleted: false },
    { id: 3, text: "हम", start: 1.5, end: 1.8, speaker: 0, deleted: false },
    { id: 4, text: "मतलब", start: 2.0, end: 2.35, speaker: 0, deleted: false },
    { id: 5, text: "AI", start: 3.1, end: 3.45, speaker: 0, deleted: false },
    { id: 6, text: "सीखेंगे।", start: 3.55, end: 4.1, speaker: 0, deleted: false },
  ];
  const segments: Array<[number, number]> = [
    [0.2, 1.8],
    [2.0, 2.35],
    [2.45, 2.95], // uncovered hesitation / speech gap
    [3.1, 4.1],
  ];
  const frames = speechFramesFromSegments(segments, Math.round(5.0 * VAD_SAMPLE_RATE));
  const untranscribed = findUncoveredSpeechCandidates(words, frames);
  assert(untranscribed.length === 1, "Expected 1 uncovered VAD gap");

  useEditorStore.getState().setWords(words);
  useEditorStore.getState().setUntranscribedCandidates(untranscribed);
  // Also place an unrelated manual blade cut at 4.3..4.7s to prove restore never overwrites it
  useEditorStore.getState().cutRanges([{ start: 4.3, end: 4.7 }]);

  // 1. Bulk Remove Confirmed Fillers -> removes ONLY id=1 ("उम्म,") in 1 undo step
  const det1 = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "hinglish",
    untranscribed: useEditorStore.getState().untranscribedCandidates,
  });
  assert(det1.confirmedActive.length === 1, "1 Confirmed active filler");
  assert(det1.possibleActive.length === 3, "3 Possible active items (तो,, मतलब, acoustic-gap)");

  useEditorStore.getState().removeFillerCandidates(det1.confirmedActive);
  assert(useEditorStore.getState().words[1].deleted, "Confirmed filler deleted");
  assert(!useEditorStore.getState().words[0].deleted, "Possible words untouched");

  // 2. Bulk Remove Possible Fillers -> removes तो,, मतलब, AND [2.45..2.95] gap in 1 undo step
  const det2 = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "hinglish",
    untranscribed: useEditorStore.getState().untranscribedCandidates,
    cuts: getCutRanges(useEditorStore.getState().words, 5.0, useEditorStore.getState().manualCuts),
    removedRecords: useEditorStore.getState().removedFillerRecords,
  });
  useEditorStore.getState().removeFillerCandidates(det2.possibleActive);
  let s = useEditorStore.getState();
  assert(s.words[0].deleted && s.words[4].deleted, "Possible words deleted");
  assert(
    s.manualCuts.some((c) => Math.abs(c.start - 2.45) < 0.05) &&
      s.manualCuts.some((c) => Math.abs(c.start - 4.3) < 0.05),
    "Acoustic gap cut added without overwriting existing manual cut"
  );

  // 3. Bulk Restore Confirmed Fillers -> ONLY id=1 restored! Possible words & manual cut stay deleted!
  useEditorStore.getState().restoreFillerCategory("confirmed");
  s = useEditorStore.getState();
  assert(!s.words[1].deleted, "Confirmed filler restored");
  assert(
    s.words[0].deleted && s.words[4].deleted && s.manualCuts.length === 2,
    "Restoring Confirmed MUST NOT restore Possible words or acoustic/manual cuts"
  );

  // 4. Bulk Restore Possible Fillers -> restores Possible words & acoustic gap, leaves manual cut 4.3..4.7!
  useEditorStore.getState().restoreFillerCategory("possible");
  s = useEditorStore.getState();
  assert(!s.words[0].deleted && !s.words[4].deleted, "Possible words restored");
  assert(
    s.manualCuts.length === 1 && Math.abs(s.manualCuts[0].start - 4.3) < 0.05,
    "Restoring Possible restores its acoustic-gap cut without deleting unrelated manual cut"
  );

  // 5. Undo restores previous batch in 1 step, redo re-applies cleanly
  useEditorStore.getState().undo();
  assert(useEditorStore.getState().words[0].deleted, "Single undo reverted Restore Possible");
  useEditorStore.getState().redo();
  assert(!useEditorStore.getState().words[0].deleted, "Redo re-applied Restore Possible");

  // 6. Click-to-Teach "This project" scope updates project rules + preserves edits on export
  const learnedProj = useEditorStore.getState().teachFillerCandidate({
    expression: "मतलब",
    scope: "project",
  });
  assert(learnedProj.scope === "project", "Project-scoped learning rule recorded");
  const detAfterLearn = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "hinglish",
    projectRules: useEditorStore.getState().projectFillerRules,
  });
  assert(
    detAfterLearn.confirmedActive.some((c) => c.text === "मतलब" && c.learned),
    "Project-learned rule immediately promotes 'मतलब' to Confirmed"
  );
  useEditorStore.getState().removeFillerCandidates(detAfterLearn.confirmedActive);
  const cutsAfter = getCutRanges(
    useEditorStore.getState().words,
    5.0,
    useEditorStore.getState().manualCuts
  );
  const keepsAfter = getKeepRanges(cutsAfter, 5.0);
  assert(keepsAfter.length >= 2 && originalToEdited(3.1, cutsAfter) < 3.1, "Timeline remaps cuts");
  const srt = serializeTranscript(useEditorStore.getState().words, "srt", {
    editedTimeline: true,
    duration: 5.0,
    cuts: cutsAfter,
    speakerLabels: false,
  });
  assert(
    !srt.includes("उम्म") && !srt.includes("मतलब") && srt.includes("AI"),
    "SRT export omits cuts"
  );

  // Removing a custom entry later does NOT break existing deleted state on words
  useEditorStore.getState().removeProjectFillerRule(learnedProj.id);
  assert(
    useEditorStore.getState().words[4].deleted,
    "Deleting rule preserves prior project word edits"
  );

  useEditorStore.getState().reset();
  console.log("Test G (Confirmed/Possible batch remove/restore, undo/redo, timeline & export): ok");
}

// ---------------------------------------------------------------------------
// Test H: New two-category UI & Click-to-Teach invariants (no routine modal)
// ---------------------------------------------------------------------------
{
  assert(
    !fs.existsSync(path.join(process.cwd(), "components", "FillerReviewDialog.tsx")),
    "Test H failed: routine FillerReviewDialog modal must be removed"
  );
  const menuSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "TranscriptToolsMenu.tsx"),
    "utf8"
  );
  assert(
    menuSrc.includes('"remove-fillers"') &&
      menuSrc.includes('"restore-fillers"') &&
      menuSrc.includes('"remove-silences"') &&
      menuSrc.includes('"restore-silences"') &&
      menuSrc.includes("alwaysShow: true") &&
      menuSrc.includes("No filler words detected") &&
      menuSrc.includes("confirmedByWordId.size") &&
      menuSrc.includes("data-tool={") &&
      !menuSrc.includes("Local AI"),
    "Test H failed: TranscriptToolsMenu must expose compact ReScript-style filler & silence tools without Local AI, always showing Remove filler words"
  );
  const panelSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "TranscriptPanel.tsx"),
    "utf8"
  );
  assert(
    panelSrc.includes("Add to Custom Fillers") &&
      panelSrc.includes('data-action="add-to-custom-fillers"') &&
      !panelSrc.includes("Always treat as filler") &&
      !panelSrc.includes("speech gap") &&
      !panelSrc.includes("bg-violet-50") &&
      panelSrc.includes("bg-rose-100") &&
      panelSrc.includes("bg-amber-100"),
    "Test H failed: TranscriptPanel must have rose/amber highlights, Add to Custom Fillers context action, and no speech gap badges or purple unicode glyph"
  );
  const drawerSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "EditorToolDrawer.tsx"),
    "utf8"
  );
  assert(
    !drawerSrc.includes("FillersToolPanel") &&
      !drawerSrc.includes("NotesPanel") &&
      drawerSrc.includes("DuplicateTakesPanel"),
    "Test H failed: EditorToolDrawer must only render DuplicateTakesPanel (no Fillers or Notes tabs)"
  );
  const settingsSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "SettingsMenu.tsx"),
    "utf8"
  );
  assert(
    settingsSrc.includes("Filler Words") && settingsSrc.includes("FillerDictionaryDialog"),
    "Test H failed: SettingsMenu must include Filler Words dictionary management"
  );
  console.log("Test H (Simplified UI & Add to Custom Fillers invariants): ok");
}

// ---------------------------------------------------------------------------
// Section 13 Evaluation Corpus: Multi-Pass Precision / Recall / F1 / FPR
// ---------------------------------------------------------------------------
{
  type CorpusItem = {
    label: string;
    tokens: string[];
    expectedConfirmedIndices: number[];
    expectedPossibleIndices: number[];
    vadSegments?: Array<[number, number]>;
    expectedOmitted?: [number, number];
  };

  const corpus: CorpusItem[] = [
    {
      label: "utt-01",
      tokens: ["तो,", "उम्म,", "guys,", "आज", "हम", "एक", "नया", "AI", "tool", "बनाने", "वाले", "हैं।"],
      expectedConfirmedIndices: [1],
      expectedPossibleIndices: [0],
    },
    {
      label: "utt-02",
      tokens: ["मैंने,", "मतलब,", "इस", "video", "को", "Premiere", "Pro", "में", "edit", "किया।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [1],
    },
    {
      label: "utt-03",
      tokens: ["हम्म,", "okay,", "let's", "start."],
      expectedConfirmedIndices: [0],
      expectedPossibleIndices: [1],
    },
    {
      label: "utt-04",
      tokens: ["अच्छा,", "तो", "आज", "हम", "एक", "नया", "प्रोजेक्ट", "बना", "रहे", "हैं।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [0, 1],
    },
    {
      label: "utt-05",
      tokens: ["उह...", "basically,", "यह", "API", "local", "GPU", "पर", "चलती", "है।"],
      expectedConfirmedIndices: [0],
      expectedPossibleIndices: [1],
    },
    {
      label: "utt-06",
      tokens: ["यार,", "हम", "सब", "ने", "बहुत", "मेहनत", "की", "है।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [0],
    },
    {
      label: "utt-07",
      tokens: ["अं,", "you", "know,", "latency", "काफी", "कम", "हो", "गई।"],
      expectedConfirmedIndices: [0],
      expectedPossibleIndices: [1],
    },
    {
      label: "utt-08",
      tokens: ["हाँ,", "उम्म्म", "इसका", "मतलब", "साफ", "है।"],
      expectedConfirmedIndices: [1],
      expectedPossibleIndices: [0, 3],
    },
    {
      label: "utt-09",
      tokens: ["देखो", "I", "mean,", "erm,", "यहाँ", "तीन", "steps", "हैं।"],
      expectedConfirmedIndices: [3],
      expectedPossibleIndices: [0, 1],
    },
    {
      label: "utt-10",
      tokens: ["बस,", "उह,", "इतना", "ही", "करना", "था।"],
      expectedConfirmedIndices: [1],
      expectedPossibleIndices: [0],
    },
    {
      label: "utt-11-meaningful-clean",
      tokens: ["हमने", "धीरे", "धीरे", "अलग-अलग", "video", "export", "कर", "दिया", "है।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [],
    },
    {
      label: "utt-12-repetition-false-start",
      tokens: ["मैं-मैं", "बिल्-", "प्रोजेक्ट", "बना", "रहा", "हूँ।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [0, 1],
    },
    {
      label: "utt-13-vad-gap",
      tokens: ["सबसे", "पहले", "terminal", "खोलिए।"],
      expectedConfirmedIndices: [],
      expectedPossibleIndices: [],
      vadSegments: [
        [0.5, 1.25],
        [1.55, 2.0],
        [2.3, 3.05],
      ],
      expectedOmitted: [1.55, 2.0],
    },
    {
      label: "utt-14-hindi-vocals",
      tokens: ["अँ,", "हुं", "उहं", "हं", "अब", "शुरू", "करें।"],
      expectedConfirmedIndices: [0, 1, 2, 3],
      expectedPossibleIndices: [],
    },
    {
      label: "utt-15",
      tokens: ["Uh,", "so", "actually", "हम", "तुरंत", "test", "शुरू", "करते", "हैं।"],
      expectedConfirmedIndices: [0],
      expectedPossibleIndices: [1, 2],
    },
  ];

  let cTp = 0,
    cFp = 0,
    cFn = 0,
    cTn = 0;
  let pTp = 0,
    pFp = 0,
    pFn = 0;
  let vTp = 0,
    vFp = 0,
    vFn = 0,
    vMaxErr = 0;

  for (const item of corpus) {
    const words =
      item.label === "utt-13-vad-gap"
        ? [
            { id: 0, text: "सबसे", start: 0.5, end: 0.85, speaker: 0, deleted: false },
            { id: 1, text: "पहले", start: 0.9, end: 1.25, speaker: 0, deleted: false },
            { id: 2, text: "terminal", start: 2.3, end: 2.65, speaker: 0, deleted: false },
            { id: 3, text: "खोलिए।", start: 2.7, end: 3.05, speaker: 0, deleted: false },
          ]
        : wordsFromList(item.tokens);

    const det = detectFillerCandidates({ words, transcriptLanguage: "hinglish" });
    const predConf = new Set(det.confirmedActive.flatMap((c) => c.wordIds));
    const gtConf = new Set(item.expectedConfirmedIndices);
    for (let i = 0; i < words.length; i++) {
      const p = predConf.has(i);
      const g = gtConf.has(i);
      if (p && g) cTp++;
      else if (p && !g) cFp++;
      else if (!p && g) cFn++;
      else cTn++;
    }

    const predPoss = new Set(det.possibleActive.map((c) => c.wordIds[0]));
    const gtPoss = new Set(item.expectedPossibleIndices);
    for (const i of predPoss) {
      if (gtPoss.has(i)) pTp++;
      else pFp++;
    }
    for (const i of gtPoss) {
      if (!predPoss.has(i)) pFn++;
    }

    if (item.vadSegments) {
      const maxEnd = Math.max(...item.vadSegments.map((s) => s[1])) + 0.5;
      const frames = speechFramesFromSegments(
        item.vadSegments,
        Math.round(maxEnd * VAD_SAMPLE_RATE)
      );
      const omitted = findUncoveredSpeechCandidates(words, frames);
      if (item.expectedOmitted) {
        if (omitted.length >= 1) {
          vTp++;
          vFp += Math.max(0, omitted.length - 1);
          vMaxErr = Math.max(
            vMaxErr,
            Math.abs(omitted[0].start - item.expectedOmitted[0]),
            Math.abs(omitted[0].end - item.expectedOmitted[1])
          );
        } else {
          vFn++;
        }
      }
    }
  }

  const cPrec = cTp / (cTp + cFp);
  const cRec = cTp / (cTp + cFn);
  const cF1 = (2 * cPrec * cRec) / (cPrec + cRec);
  const cFpr = cFp / (cFp + cTn);
  const pPrec = pTp / (pTp + pFp);
  const pRec = pTp / (pTp + pFn);
  const vPrec = vTp / (vTp + vFp);
  const vRec = vTp / (vTp + vFn);

  console.log(
    `Eval metrics: confirmed P=${(cPrec * 100).toFixed(1)}% R=${(cRec * 100).toFixed(1)}% F1=${(cF1 * 100).toFixed(1)}% FPR=${(cFpr * 100).toFixed(1)}% | possible P=${(pPrec * 100).toFixed(1)}% R=${(pRec * 100).toFixed(1)}% | VAD P=${(vPrec * 100).toFixed(1)}% R=${(vRec * 100).toFixed(1)}% maxBoundErr=${vMaxErr.toFixed(3)}s`
  );

  assert(cFpr === 0, `Expected 0% Confirmed FPR, got ${cFpr}`);
  assert(cF1 === 1, `Expected 100% Confirmed F1 on corpus, got ${cF1}`);
  assert(pPrec === 1 && pRec === 1, `Expected 100% Possible P/R on corpus, got ${pPrec}/${pRec}`);
  assert(vPrec === 1 && vRec === 1, "Expected 100% VAD omission recovery");
  assert(vMaxErr <= 0.05, `Expected VAD bound error <= 0.05s, got ${vMaxErr}`);
}

// Keep unused import check happy for findFillerReviewCandidates/findDeletedFillerWordIds
assert(typeof findFillerReviewCandidates === "function", "findFillerReviewCandidates exported");
assert(typeof findDeletedFillerWordIds === "function", "findDeletedFillerWordIds exported");

// ---------------------------------------------------------------------------
// Test I: Phase 3 simplified custom fillers (context menu, phrase boundaries,
// language scoping, duplicate prevention, undo/redo)
// ---------------------------------------------------------------------------
{
  resetCustomFillersForTest([]);
  useEditorStore.getState().reset();
  useEditorStore.setState({
    transcriptLanguage: "hinglish",
    status: "ready",
    duration: 6,
    words: [
      { id: 0, text: "basic", start: 0.1, end: 0.35, speaker: 0, deleted: false },
      { id: 1, text: "concept", start: 0.4, end: 0.8, speaker: 0, deleted: false },
      { id: 2, text: "basically", start: 0.9, end: 1.25, speaker: 0, deleted: false },
      { id: 3, text: "matlab", start: 1.3, end: 1.65, speaker: 0, deleted: false },
      { id: 4, text: "you", start: 1.7, end: 1.9, speaker: 0, deleted: false },
      { id: 5, text: "know", start: 1.92, end: 2.15, speaker: 0, deleted: false },
      { id: 6, text: "important", start: 2.2, end: 2.7, speaker: 0, deleted: false },
      { id: 7, text: "basically,", start: 2.8, end: 3.1, speaker: 0, deleted: false },
    ],
  });

  // 1. Add single word via context action -> automatic "hinglish" language + created=true
  const res1 = useEditorStore.getState().addTranscriptCustomFiller({
    expression: "basically",
  });
  assert(res1.created === true, "First custom filler add returns created=true");
  assert(res1.entry.language === "hinglish", "Automatic rule language matches transcript");

  // 2. Duplicate prevention
  const resDup = useEditorStore.getState().addTranscriptCustomFiller({
    expression: "basically,",
  });
  assert(resDup.created === false, "Duplicate custom filler does not create a second rule");
  assert(loadCustomFillers().length === 1, "Personal rules stay deduplicated");

  // 3. Phrase boundary & word-boundary matching (partial "basic" must NEVER match "basically")
  const resPhrase = useEditorStore.getState().addTranscriptCustomFiller({
    expression: "you know",
  });
  assert(resPhrase.created === true && resPhrase.entry.kind === "phrase", "Phrase rule added");

  const detHinglish = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "hinglish",
  });
  const confirmedIds = new Set(detHinglish.confirmedActive.flatMap((c) => c.wordIds));
  assert(!confirmedIds.has(0), "Partial substring word 'basic' must NOT match 'basically'");
  assert(confirmedIds.has(2) && confirmedIds.has(7), "Both 'basically' occurrences detected");
  assert(confirmedIds.has(4) && confirmedIds.has(5), "Phrase 'you know' matched");

  // 4. Unrelated language isolation: rule created in Hinglish does NOT apply in Marathi or English
  const detEnglish = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "en",
  });
  assert(
    !detEnglish.confirmedActive.some((c) => c.wordIds.includes(2)),
    "Hinglish custom rule must not affect English transcripts"
  );
  const detMarathi = detectFillerCandidates({
    words: useEditorStore.getState().words,
    transcriptLanguage: "mr",
  });
  assert(
    !detMarathi.confirmedActive.some((c) => c.wordIds.includes(2)),
    "Hinglish custom rule must not affect Marathi transcripts"
  );

  // 5. Undo removes newly added custom filler rule; Redo restores it cleanly
  useEditorStore.getState().undo();
  assert(loadCustomFillers().length === 1, "Undo removes phrase rule cleanly");
  useEditorStore.getState().redo();
  assert(loadCustomFillers().length === 2, "Redo restores phrase rule cleanly");

  // 6. Bulk Remove Confirmed & Restore Confirmed still work cleanly
  const { removedWords } = useEditorStore
    .getState()
    .removeFillerCandidates(detHinglish.confirmedActive);
  assert(removedWords === 4, `Expected 4 custom confirmed words removed, got ${removedWords}`);
  const { restoredWords } = useEditorStore.getState().restoreFillerCategory("confirmed");
  assert(restoredWords === 4, "Restore Confirmed restores custom filler words");

  resetCustomFillersForTest([]);
  useEditorStore.getState().reset();
  console.log("Test I (Simplified custom fillers, phrases, scoping, duplicates & undo/redo): ok");
}

console.log("ALL HINGLISH FILLER TESTS PASSED");
