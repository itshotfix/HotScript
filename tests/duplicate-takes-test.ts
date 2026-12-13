/**
 * Comprehensive unit & integration test suite for HotScript Duplicate Take Intelligence.
 *
 * Covers:
 * - TYPE 1: Exact & near-identical repeated takes (English, Hindi, Hinglish, cross-script
 *   Romanized <-> Devanagari <-> Mixed, contractions, punctuation, minor ASR diffs).
 * - TYPE 2: Partial / incomplete / restarted takes (2 takes, 3 progressive takes,
 *   abandoned + restart, partial overlap, different ending, distant repeat).
 * - GROUP-LEVEL: Completeness & redundancy ranking Rules A–F, unique-word protection,
 *   stopword-only non-merge, transitive-chaining non-merge, cross-speaker ambiguity.
 * - REAL AUDIO BENCHMARK: Non-crashing & inspected output on IMG_9487 Hinglish fixture.
 *
 * Run: npx tsx tests/duplicate-takes-test.ts
 */

import fs from "node:fs";
import path from "node:path";
import {
  analyzeDuplicateTakes,
  planDuplicateRemoval,
  planSafeDuplicateCuts,
} from "../lib/duplicateTakes";
import { findOversizedWordCandidates } from "../lib/disfluencies";
import { cutRangeAt, getCutRanges, isWordCutOut } from "../lib/edits";
import {
  MULTILINGUAL_STOPWORDS,
  normalizeWordForComparison,
  tokensRoughlyEqual,
  transliterateDevanagariToPhonetic,
} from "../lib/scriptEquivalence";
import { useEditorStore } from "../lib/store";
import type { Word } from "../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

interface UtteranceSpec {
  text: string;
  speaker?: number;
  /** Gap before this utterance (in seconds). Default 0.9s pause so utterances segment cleanly. */
  gapBefore?: number;
  step?: number;
}

function buildWordsFromUtterances(specs: UtteranceSpec[]): Word[] {
  const words: Word[] = [];
  let cursor = 0.5;
  let nextId = 0;

  for (let sIdx = 0; sIdx < specs.length; sIdx++) {
    const spec = specs[sIdx];
    const gap = sIdx === 0 ? 0 : (spec.gapBefore ?? 0.9);
    cursor += gap;
    const step = spec.step ?? 0.38;
    const dur = Math.min(0.28, step * 0.75);
    const tokens = spec.text.split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      words.push({
        id: nextId++,
        text: tok,
        start: Number(cursor.toFixed(3)),
        end: Number((cursor + dur).toFixed(3)),
        speaker: spec.speaker ?? 0,
        deleted: false,
      });
      cursor += step;
    }
  }
  return words;
}

function runTest(name: string, fn: () => void) {
  fn();
  console.log(`PASS: ${name}`);
}

// =========================================================================
// CROSS-SCRIPT EQUIVALENCE PRIMITIVES
// =========================================================================

runTest("Script equivalence: Devanagari <-> Romanized Hinglish phonetic bridge", () => {
  const dev = transliterateDevanagariToPhonetic("आज मैं घर जा रहा हूँ");
  assert(
    tokensRoughlyEqual(
      normalizeWordForComparison("aaj", 0, 0).canonicalTokens[0],
      normalizeWordForComparison("आज", 0, 1).canonicalTokens[0]
    ),
    `Expected आज ~= aaj, got ${dev}`
  );
  assert(
    tokensRoughlyEqual(
      normalizeWordForComparison("ghar", 0, 0).canonicalTokens[0],
      normalizeWordForComparison("घर", 0, 1).canonicalTokens[0]
    ),
    `Expected घर ~= ghar, got ${dev}`
  );
});

// =========================================================================
// TYPE 1 — EXACT / NEAR-IDENTICAL REPEATED TAKES
// =========================================================================

runTest("TYPE 1.1: Exact repeated English sentence", () => {
  const words = buildWordsFromUtterances([
    { text: "Today we are editing a podcast episode." },
    { text: "Today we are editing a podcast episode." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1, got ${res.groups[0].matchType}`);
  assert(res.groups[0].takes.length === 2, `Expected 2 takes, got ${res.groups[0].takes.length}`);
  assert(
    res.groups[0].suggestedRemovalIds.length === 1,
    `Expected 1 suggested removal, got ${res.groups[0].suggestedRemovalIds.length}`
  );
});

runTest("TYPE 1.2: Exact repeated Hindi sentence (Devanagari)", () => {
  const words = buildWordsFromUtterances([
    { text: "आज हम वीडियो एडिटिंग सीखेंगे।" },
    { text: "आज हम वीडियो एडिटिंग सीखेंगे।" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hi" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1, got ${res.groups[0].matchType}`);
  assert(res.groups[0].takes.length === 2, `Expected 2 takes`);
});

runTest("TYPE 1.3: Near-identical Hinglish takes with minor wording variation", () => {
  const words = buildWordsFromUtterances([
    { text: "Aaj main आपको बताने वाला हूँ की video edit kaise kare." },
    { text: "Aaj main आपको बताने वाला हूँ की video edit kaise karein." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1, got ${res.groups[0].matchType}`);
});

runTest("TYPE 1.4: Contraction variation ('I'm' vs 'I am' vs 'gonna')", () => {
  const words = buildWordsFromUtterances([
    { text: "Today I'm going to show you how to edit videos." },
    { text: "Today I am going to show you how to edit videos." },
    { text: "Today I'm gonna show you how to edit videos." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1, got ${res.groups[0].matchType}`);
  assert(res.groups[0].takes.length === 3, `Expected 3 takes, got ${res.groups[0].takes.length}`);
});

runTest("TYPE 1.5: Romanized Hindi vs Devanagari Hindi vs Mixed Hinglish", () => {
  const words = buildWordsFromUtterances([
    { text: "Aaj main ghar ja raha hoon." },
    { text: "आज मैं घर जा रहा हूँ।" },
    { text: "Aaj main घर जा raha hoon." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1, got ${res.groups[0].matchType}`);
  assert(res.groups[0].takes.length === 3, `Expected 3 takes, got ${res.groups[0].takes.length}`);
});

runTest("TYPE 1.6: Punctuation and casing differences only", () => {
  const words = buildWordsFromUtterances([
    { text: "so welcome back to the channel," },
    { text: "So, welcome back to the channel!" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].matchType === "type1", `Expected type1`);
});

runTest("TYPE 1.7: Minor ASR typo differences across repeated takes", () => {
  const words = buildWordsFromUtterances([
    { text: "We should always back up our timeline projects regularly." },
    { text: "We shoud alwayz backup our timline projects regularly." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].takes.length === 2, `Expected 2 takes`);
});

runTest("TYPE 1.8: Multiple repetitions (4x) of the same line grouped together", () => {
  const words = buildWordsFromUtterances([
    { text: "इस वीडियो में हम बात करेंगे Hinglish editing के बारे में।" },
    { text: "इस वीडियो में हम बात करेंगे Hinglish editing के बारे में।" },
    { text: "इस वीडियो में हम बात करेंगे Hinglish editing के बारे में।" },
    { text: "इस वीडियो में हम बात करेंगे Hinglish editing के बारे में।" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  assert(res.groups[0].takes.length === 4, `Expected 4 takes, got ${res.groups[0].takes.length}`);
  assert(
    res.groups[0].recommendedKeeperId === res.groups[0].takes[3].id,
    `Expected last take (Take 4) kept, got ${res.groups[0].recommendedKeeperId}`
  );
  assert(
    res.groups[0].suggestedRemovalIds.length === 3,
    `Expected 3 earlier takes removed, got ${res.groups[0].suggestedRemovalIds.length}`
  );
});

// =========================================================================
// TYPE 2 — PARTIAL / INCOMPLETE / RESTARTED TAKES
// =========================================================================

runTest("TYPE 2.1: Short incomplete start + full complete sentence", () => {
  const words = buildWordsFromUtterances([
    { text: "I wanted to tell you" },
    { text: "I wanted to tell you something important about audio levels." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  const g = res.groups[0];
  assert(g.matchType === "type2", `Expected type2, got ${g.matchType}`);
  assert(g.takes.length === 2, `Expected 2 takes`);
  assert(g.recommendedKeeperId === g.takes[1].id, `Expected full take 2 as keeper`);
  assert(g.suggestedRemovalIds.includes(g.takes[0].id), `Expected take 1 suggested for removal`);
});

runTest("TYPE 2.2: Three progressive Hinglish takes (2 incomplete + 1 complete)", () => {
  const words = buildWordsFromUtterances([
    { text: "आज हम बात करेंगे—" },
    { text: "आज हम बात करेंगे कि वीडियो एडिट—" },
    { text: "आज हम बात करेंगे कि वीडियो एडिटिंग कैसे शुरू करें।" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  const g = res.groups[0];
  assert(g.matchType === "type2", `Expected type2, got ${g.matchType}`);
  assert(g.takes.length === 3, `Expected 3 takes, got ${g.takes.length}`);
  assert(g.recommendedKeeperId === g.takes[2].id, `Expected 3rd complete take as keeper`);
  assert(
    g.suggestedRemovalIds.length === 2,
    `Expected 2 suggested removals, got ${g.suggestedRemovalIds.length}`
  );
});

runTest("TYPE 2.3: Same opening repeated 3 times before continuing", () => {
  const words = buildWordsFromUtterances([
    { text: "So the biggest mistake..." },
    { text: "So the biggest mistake creators make" },
    { text: "So the biggest mistake creators make is skipping room tone checks." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  const g = res.groups[0];
  assert(g.takes.length === 3, `Expected 3 takes, got ${g.takes.length}`);
  assert(g.recommendedKeeperId === g.takes[2].id, `Expected final complete take as keeper`);
  assert(g.suggestedRemovalIds.length === 2, `Expected 2 incomplete takes removed`);
});

runTest("TYPE 2.4: Same start + meaningfully different second half (Rule E)", () => {
  const words = buildWordsFromUtterances([
    { text: "जब आप वीडियो एक्सपोर्ट करें तो हमेशा 4K resolution और high bitrate चुनें।" },
    { text: "जब आप वीडियो एक्सपोर्ट करें तो पहले audio loudness को -14 LUFS पर चेक करें।" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  if (res.groups.length === 1) {
    const g = res.groups[0];
    assert(
      g.suggestedRemovalIds.length === 0,
      `Meaningfully different completions should not auto-suggest removal; got ${g.suggestedRemovalIds.length}`
    );
  }
});

runTest("TYPE 2.5: Abandoned thought inline + full restart inside single continuous flow", () => {
  // Single block separated by pause-free dash/hesitation or slight gap
  const words = buildWordsFromUtterances([
    {
      text: "मेरा मतलब है कि जब हम— मेरा मतलब है कि जब हम स्क्रिप्ट लिखते हैं तो हुक मजबूत होना चाहिए।",
    },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(
    res.groups.length === 1,
    `Expected inline restart to split and form 1 group, got ${res.groups.length}`
  );
  const g = res.groups[0];
  assert(g.takes.length === 2, `Expected 2 split takes, got ${g.takes.length}`);
  assert(g.recommendedKeeperId === g.takes[1].id, `Expected restarted full sentence as keeper`);
});

runTest("TYPE 2.6: Partial overlap in middle/end of take", () => {
  const words = buildWordsFromUtterances([
    { text: "timeline पर अनावश्यक कट्स हटाने से वीडियो तेज चलता है" },
    { text: "और आखिर में timeline पर अनावश्यक कट्स हटाने से वीडियो तेज चलता है ताकि दर्शक जुड़े रहें।" },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(
    res.groups.length === 1,
    `Expected partial containment overlap group, got ${res.groups.length}`
  );
  assert(
    res.groups[0].recommendedKeeperId === res.groups[0].takes[1].id,
    `Expected fuller take kept`
  );
});

runTest("TYPE 2.7: Interrupted sentence repeated later in the recording (distant repeat)", () => {
  const words = buildWordsFromUtterances([
    { text: "In the final step we calibrate color balance..." },
    { text: "Wait hold on let me grab water quickly before continuing the next module." },
    { text: "Okay microphone is back in position and levels look solid right now." },
    { text: "In the final step we calibrate color balance and export the master clip." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected distant repeat group, got ${res.groups.length}`);
  assert(
    res.groups[0].takes.length === 2,
    `Expected the 2 takes grouped together despite intervening lines`
  );
});

// =========================================================================
// GROUP-LEVEL TESTS — RANKING RULES A–F & SAFETY
// =========================================================================

runTest("GROUP 1 (Rule A): 3 takes, 1 complete, 2 incomplete -> keep complete, remove 2", () => {
  const words = buildWordsFromUtterances([
    { text: "To make crisp cuts in..." },
    { text: "To make crisp cuts in HotScript you should" },
    { text: "To make crisp cuts in HotScript you should zoom into the waveform first." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group`);
  const g = res.groups[0];
  assert(g.status === "recommended", `Expected recommended status, got ${g.status}`);
  assert(g.recommendedKeeperId === g.takes[2].id, `Expected 3rd take kept`);
  assert(g.suggestedRemovalIds.length === 2, `Expected 2 takes recommended for removal`);
});

runTest(
  "GROUP 2 (Rule B): 3 takes, 1 incomplete + 2 identical complete -> remove incomplete & earlier complete, keep later",
  () => {
    const words = buildWordsFromUtterances([
      { text: "दोस्तों आज हम सीखेंगे..." },
      { text: "दोस्तों आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।" },
      { text: "दोस्तों आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।" },
    ]);
    const res = analyzeDuplicateTakes(words, { language: "hinglish" });
    assert(res.groups.length === 1, `Expected 1 group`);
    const g = res.groups[0];
    assert(g.recommendedKeeperId === g.takes[2].id, `Expected later complete Take 3 kept`);
    assert(
      g.suggestedRemovalIds.includes(g.takes[0].id),
      `Expected incomplete take 0 suggested for removal`
    );
    assert(
      g.suggestedRemovalIds.includes(g.takes[1].id),
      `Expected earlier identical complete take 1 suggested for removal`
    );
    assert(g.takes[2].recommendedAction === "keep", `Expected take 2 action=keep`);
  }
);

runTest("GROUP 3 (Rule C): All 3 takes incomplete -> manual review, zero auto-remove", () => {
  const words = buildWordsFromUtterances([
    { text: "मैं आपको यह दिखाना चाहता हूँ और..." },
    { text: "मैं आपको यह दिखाना चाहता हूँ और फिर..." },
    { text: "मैं आपको यह दिखाना चाहता हूँ और लेकिन..." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "hinglish" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  const g = res.groups[0];
  assert(
    g.status === "manual-review",
    `Expected manual-review when all incomplete, got ${g.status}`
  );
  assert(g.suggestedRemovalIds.length === 0, `Expected 0 suggested removals when all incomplete`);
});

runTest(
  "GROUP 4 (Rule D): Unique important detail in take 1 -> warning + do not blindly discard",
  () => {
    const words = buildWordsFromUtterances([
      {
        text: "Our quarterly revenue reached 450000 dollars in September because of creator sponsorships.",
      },
      {
        text: "Our quarterly revenue reached strong ongoing growth in September because of creator sponsorships.",
      },
    ]);
    const res = analyzeDuplicateTakes(words, { language: "en" });
    assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
    const g = res.groups[0];
    assert(g.hasUniqueContentWarning, `Expected unique content warning for '450000 dollars'`);
    const firstTake = g.takes[0];
    assert(firstTake.uniqueWordIds.length > 0, `Expected uniqueWordIds flagged on take 1`);
    assert(
      firstTake.recommendedAction !== "remove",
      `Rule D: unique-detail take should never be suggested for removal, got ${firstTake.recommendedAction}`
    );
  }
);

runTest("GROUP 5: Unrelated sentences sharing common stopwords NEVER merged", () => {
  const words = buildWordsFromUtterances([
    { text: "I am going to the grocery store to buy fresh apples." },
    { text: "I am going to the recording studio to test microphones." },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(
    res.groups.length === 0,
    `Expected 0 groups for unrelated lines sharing 'I am going to the', got ${res.groups.length}`
  );
});

runTest("GROUP 6: Transitive A~B and B~C without A~C must NOT chain unrelated A & C", () => {
  // A and B overlap strongly on first clause; B bridges first+second clause;
  // C matches only B's unrelated second clause (zero overlap with A).
  const words = buildWordsFromUtterances([
    { text: "Lighting setup determines camera exposure across every indoor studio shot." },
    {
      text: "Lighting setup determines camera exposure while condenser microphones capture clean vocal dialogue.",
    },
    {
      text: "Wireless condenser microphones capture clean vocal dialogue during outdoor documentary interviews.",
    },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  for (const g of res.groups) {
    const hasA = g.takes.some((t) => t.text.includes("indoor studio shot"));
    const hasC = g.takes.some((t) => t.text.includes("outdoor documentary"));
    assert(!(hasA && hasC), `Transitive chaining check failed: A and C merged into group ${g.id}`);
  }
});

runTest("GROUP 7 (Rule F): Cross-speaker repeats trigger manual review", () => {
  const words = buildWordsFromUtterances([
    { text: "Always normalize audio before exporting.", speaker: 0 },
    { text: "Always normalize audio before exporting.", speaker: 1 },
  ]);
  const res = analyzeDuplicateTakes(words, { language: "en" });
  assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
  const g = res.groups[0];
  assert(g.crossSpeaker, `Expected crossSpeaker = true`);
  assert(g.status === "manual-review", `Expected manual-review for cross-speaker repeat`);
  assert(g.suggestedRemovalIds.length === 0, `Expected 0 auto-suggested removals across speakers`);
});

// =========================================================================
// EDITING SAFETY, BATCH CONFIRMATION, UNDO / REDO & PROJECT ISOLATION TESTS
// =========================================================================

runTest(
  "SAFETY 1: Non-destructive batch removal keeps original text/timestamps & excludes unrelated adjacent words",
  () => {
    useEditorStore.getState().reset();
    const words = buildWordsFromUtterances([
      { text: "Intro welcome creators to HotScript." },
      { text: "Aaj hum dekhenge—" },
      { text: "Aaj hum dekhenge ki editing kaise kare." },
      { text: "Finally subscribe for more updates." },
    ]);
    useEditorStore.setState({ words, duration: 25, status: "ready" });

    const analysis = analyzeDuplicateTakes(words, { language: "hinglish" });
    assert(analysis.groups.length === 1, "Expected 1 duplicate group");
    const g = analysis.groups[0];
    const idsToRemove = g.takes
      .filter((t) => g.suggestedRemovalIds.includes(t.id))
      .flatMap((t) => t.wordIds);

    // Adjacent intro and outro word IDs
    const introWordId = words[0].id;
    const outroWordId = words[words.length - 1].id;
    assert(!idsToRemove.includes(introWordId), "Intro word must not be in removal batch");
    assert(!idsToRemove.includes(outroWordId), "Outro word must not be in removal batch");

    const removedCount = useEditorStore.getState().removeDuplicateTakeBatch(idsToRemove);
    assert(removedCount === idsToRemove.length, `Expected ${idsToRemove.length} removed`);

    const afterWords = useEditorStore.getState().words;
    assert(afterWords.length === words.length, "Word array length & timestamps remain preserved");
    assert(!afterWords[0].deleted, "Adjacent intro word stays kept");
    assert(!afterWords[afterWords.length - 1].deleted, "Adjacent outro word stays kept");
    const cutRanges = getCutRanges(afterWords, 25, []);
    assert(cutRanges.length > 0, "Deleted duplicate take creates non-destructive cut range");
  }
);

runTest(
  "SAFETY 2: Single atomic Undo & Redo restores/reapplies multi-group batch completely",
  () => {
    useEditorStore.getState().reset();
    const words = buildWordsFromUtterances([
      { text: "First take intro is very clear." },
      { text: "First take intro is very clear." },
      { text: "Middle narrative connects scenes together cleanly." },
      { text: "Second line about audio..." },
      { text: "Second line about audio normalization works reliably." },
    ]);
    useEditorStore.setState({ words, duration: 30, status: "ready" });

    const analysis = analyzeDuplicateTakes(words, { language: "en" });
    assert(analysis.groups.length === 2, `Expected 2 groups, got ${analysis.groups.length}`);
    const batchIds = analysis.groups.flatMap((g) =>
      g.takes.filter((t) => g.suggestedRemovalIds.includes(t.id)).flatMap((t) => t.wordIds)
    );
    assert(batchIds.length > 0, "Expected non-empty batch removal ids");

    const removed = useEditorStore.getState().removeDuplicateTakeBatch(batchIds);
    assert(removed === batchIds.length, "All batch words marked deleted in one batch");
    assert(
      useEditorStore.getState().past.length === 1,
      "Batch creates exactly 1 undo history step"
    );

    // Single Undo restores all takes across both groups
    useEditorStore.getState().undo();
    assert(
      useEditorStore.getState().words.every((w) => !w.deleted),
      "Single Undo must restore every duplicate take in batch"
    );
    assert(useEditorStore.getState().future.length === 1, "Redo stack has the undone batch");

    // Single Redo reapplies entire batch cleanly
    useEditorStore.getState().redo();
    for (const wid of batchIds) {
      const found = useEditorStore.getState().words.find((w) => w.id === wid);
      assert(Boolean(found?.deleted), `Redo must re-delete word ${wid}`);
    }
  }
);

runTest("SAFETY 3: Ignored groups persist in store & reset cleanly between projects", () => {
  useEditorStore.getState().reset();
  const words = buildWordsFromUtterances([
    { text: "Repeat line one for ignore check." },
    { text: "Repeat line one for ignore check." },
  ]);
  useEditorStore.setState({ words, duration: 15, status: "ready" });

  const initial = analyzeDuplicateTakes(words, { language: "en" });
  assert(initial.groups.length === 1, "Expected 1 initial group");
  const gid = initial.groups[0].id;

  useEditorStore.getState().ignoreDuplicateGroup(gid);
  assert(
    useEditorStore.getState().ignoredDuplicateGroupIds.includes(gid),
    "Ignored group id stored"
  );

  const afterIgnore = analyzeDuplicateTakes(words, {
    language: "en",
    ignoredGroupIds: useEditorStore.getState().ignoredDuplicateGroupIds,
  });
  assert(afterIgnore.groups[0].status === "ignored", "Group status reflects ignored state");
  assert(afterIgnore.suggestedRemovalCount === 0, "Ignored group contributes 0 suggested removals");

  useEditorStore.getState().restoreDuplicateGroup(gid);
  assert(
    !useEditorStore.getState().ignoredDuplicateGroupIds.includes(gid),
    "Restoring group clears ignore flag"
  );

  // Clean reset between projects
  useEditorStore.getState().ignoreDuplicateGroup(gid);
  useEditorStore.getState().reset();
  assert(
    useEditorStore.getState().ignoredDuplicateGroupIds.length === 0,
    "Project reset clears ignored duplicate groups"
  );
  useEditorStore.getState().reset();
});

runTest(
  "SAFETY 5: planSafeDuplicateCuts absorbs dangling fragments, aligns to silences, and keeps sentences whole",
  () => {
    // Utterance 0: "तो" (dangling starter, 0.1s before duplicate take) + "आज हम सीखेंगे" (duplicate take)
    // Silence 0.9s
    // Utterance 1: "आज हम सीखेंगे HotScript कैसे काम करता है।" (protected best take)
    const words = buildWordsFromUtterances([
      { text: "तो आज हम सीखेंगे" },
      { text: "आज हम सीखेंगे HotScript कैसे काम करता है।", gapBefore: 0.9 },
    ]);
    // Candidate duplicate take excludes "तो" (id 0), targeting ids 1..3
    const candidateIds = [1, 2, 3];
    const protectedIds = new Set(words.slice(4).map((w) => w.id));

    const plan = planSafeDuplicateCuts(words, candidateIds, protectedIds);
    assert(
      plan.expandedWordIds.includes(0),
      "Dangling starter 'तो' absorbed to avoid broken fragment"
    );
    assert(
      plan.wordIds.includes(0) && plan.wordIds.includes(3),
      "Full incomplete take span included"
    );
    assert(!plan.wordIds.some((id) => protectedIds.has(id)), "Protected best take never cut");
    assert(
      plan.brokenSentenceCount === 0,
      `Expected 0 broken sentences, got ${plan.brokenSentenceCount}`
    );
    assert(
      plan.cutRanges.length === 1 && plan.cutRanges[0].end > words[3].end,
      "Cut range aligned into silence gap"
    );
  }
);

runTest(
  "SAFETY 4: restoreDuplicateTakeBatch restores only batch-removed words and respects independent cuts",
  () => {
    const words = buildWordsFromUtterances([
      { text: "welcome to hotscript today" },
      { text: "welcome to hotscript today", gapBefore: 1.0 },
      { text: "unrelated intro sentence", gapBefore: 1.0 },
    ]);
    useEditorStore.getState().reset();
    useEditorStore.getState().setWords(words);

    // User manually deletes "unrelated" (id 8) beforehand
    useEditorStore.getState().deleteWords([8]);
    assert(useEditorStore.getState().words[8].deleted === true, "Manual cut applied first");

    // Remove duplicate take (take 1: ids 0..3)
    useEditorStore.getState().removeDuplicateTakeBatch([0, 1, 2, 3]);
    assert(
      useEditorStore.getState().removedDuplicateWordIds.length === 4,
      "Tracked 4 batch-removed words"
    );
    assert(useEditorStore.getState().words[0].deleted === true, "Duplicate take marked deleted");
    assert(useEditorStore.getState().words[4].deleted === false, "Best take kept active");

    // Restore removed duplicates
    const restored = useEditorStore.getState().restoreDuplicateTakeBatch();
    assert(restored === 4, `Expected 4 words restored, got ${restored}`);
    assert(
      useEditorStore.getState().removedDuplicateWordIds.length === 0,
      "Cleared removedDuplicateWordIds after restore"
    );
    assert(useEditorStore.getState().words[0].deleted === false, "Duplicate take restored");
    assert(useEditorStore.getState().words[8].deleted === true, "Unrelated manual cut preserved");

    // Undo restores the removed state, Redo re-restores
    useEditorStore.getState().undo();
    assert(
      useEditorStore.getState().words[0].deleted === true,
      "Undo re-deletes restored duplicates"
    );
    assert(
      useEditorStore.getState().removedDuplicateWordIds.length === 4,
      "Undo restores removedDuplicateWordIds"
    );
    useEditorStore.getState().redo();
    assert(useEditorStore.getState().words[0].deleted === false, "Redo re-restores duplicates");

    useEditorStore.getState().reset();
  }
);

runTest(
  "REPRO 1: Three identical complete takes -> remove/remove/keep via planDuplicateRemoval",
  () => {
    const words = buildWordsFromUtterances([
      { text: "आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।" },
      { text: "आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।" },
      { text: "आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।" },
    ]);
    const res = analyzeDuplicateTakes(words, { language: "hinglish" });
    assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
    assert(
      res.groups[0].takes.map((t) => t.recommendedAction).join("/") === "remove/remove/keep",
      `Expected remove/remove/keep, got ${res.groups[0].takes.map((t) => t.recommendedAction).join("/")}`
    );
    const removal = planDuplicateRemoval(words, res);
    const keptText = words
      .filter((w) => !removal.plan.wordIds.includes(w.id))
      .map((w) => w.text)
      .join(" ");
    assert(keptText === "आज हम सीखेंगे कि साउंड मिक्सिंग कैसे करते हैं।", `Unexpected kept text: ${keptText}`);
  }
);

runTest(
  "REPRO 2A & 2B: Cross-script Devanagari <-> Latin matching + negatives + 70-segment index path",
  () => {
    // 2A
    const wordsA = buildWordsFromUtterances([
      { text: "मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।" },
      { text: "I am just trying to build more skills." },
    ]);
    const resA = analyzeDuplicateTakes(wordsA, { language: "hinglish" });
    assert(
      resA.groups.length === 1 && resA.groups[0].matchType === "type1",
      "Repro 2A must group as type1"
    );

    // 2B
    const wordsB = buildWordsFromUtterances([
      { text: "मैं जस्ट ट्राइंग टू—" },
      { text: "I am just trying to build more skills." },
    ]);
    const resB = analyzeDuplicateTakes(wordsB, { language: "hinglish" });
    assert(resB.groups.length === 1, "Repro 2B must group");
    assert(
      resB.groups[0].status === "manual-review" ||
        resB.groups[0].takes.some((t) => t.recommendedAction === "needs-review") ||
        resB.groups[0].recommendedKeeperId === resB.groups[0].takes[1].id,
      "Repro 2B should surface group cleanly"
    );

    // Negatives (must NOT group)
    for (const pair of [
      ["मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।", "I am just trying to sell more cakes."],
      ["मेरा मकसद है ज्यादा लोगों तक पहुंचना।", "My goal is to reach more people."],
      ["आज का टॉपिक है कंसिस्टेंसी।", "Today the topic is consistency."],
    ]) {
      const negWords = buildWordsFromUtterances([{ text: pair[0] }, { text: pair[1] }]);
      const negRes = analyzeDuplicateTakes(negWords, { language: "hinglish" });
      assert(negRes.groups.length === 0, `Negative pair must NOT group: ${pair[0]} vs ${pair[1]}`);
    }

    // 70 unrelated filler sentences separating Repro 2A to force inverted skeleton index (>60 segments)
    const longSpecs = [{ text: "मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।" }];
    for (let i = 0; i < 70; i++) {
      longSpecs.push({
        text: `Distinct numbered episode segment ${i} covers topic alpha${i} beta${i}.`,
      });
    }
    longSpecs.push({ text: "I am just trying to build more skills." });
    const longRes = analyzeDuplicateTakes(buildWordsFromUtterances(longSpecs), {
      language: "hinglish",
    });
    assert(
      longRes.groups.some((g) => g.takes.some((t) => t.text.includes("build more skills"))),
      "Repro 2A must still group when separated by 70 unrelated sentences (>60 index path)"
    );
  }
);

runTest("REPRO 3 & 4: Inline restart + content-word protection via planDuplicateRemoval", () => {
  const words3 = buildWordsFromUtterances([
    { text: "इस कोर्स की कीमत है" },
    { text: "पांच हजार मैं जस्ट ट्राइंग टू मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।", gapBefore: 0.5 },
  ]);
  const res3 = analyzeDuplicateTakes(words3, { language: "hinglish" });
  const rem3 = planDuplicateRemoval(words3, res3);
  const kept3 = words3
    .filter((w) => !rem3.plan.wordIds.includes(w.id))
    .map((w) => w.text)
    .join(" ");
  assert(
    kept3 === "इस कोर्स की कीमत है पांच हजार मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।",
    `Repro 3 kept text mismatch: ${kept3}`
  );
  assert(rem3.plan.brokenSentenceCount === 0, "Repro 3 brokenSentenceCount must be 0");

  const words4 = buildWordsFromUtterances([
    { text: "पिछले वीडियो में हमने बात की थी।" },
    { text: "दो हजार मैं जस्ट ट्राइंग टू मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।", gapBefore: 0.6 },
  ]);
  const res4 = analyzeDuplicateTakes(words4, { language: "hinglish" });
  const rem4 = planDuplicateRemoval(words4, res4);
  const kept4 = words4
    .filter((w) => !rem4.plan.wordIds.includes(w.id))
    .map((w) => w.text)
    .join(" ");
  assert(
    kept4 === "पिछले वीडियो में हमने बात की थी। दो हजार मैं जस्ट ट्राइंग टू बिल्ड मोर स्किल्स।",
    `Repro 4 kept text mismatch: ${kept4}`
  );
  assert(rem4.plan.brokenSentenceCount === 0, "Repro 4 brokenSentenceCount must be 0");
});

runTest("SAFETY 6: Junction warning & long-recording truncation flag", () => {
  // Junction warning when kept word before cut ("मैं") equals kept word after cut ("मैं")
  const jWords = buildWordsFromUtterances([
    { text: "मैं" },
    { text: "आज हम सीखेंगे", gapBefore: 0.9 },
    { text: "मैं आज हम सीखेंगे पूरा कोर्स।", gapBefore: 0.9 },
  ]);
  const jPlan = planSafeDuplicateCuts(jWords, [1, 2, 3], new Set([0, 4, 5, 6, 7, 8, 9]));
  assert(
    jPlan.warnings.some((w) => w.includes("Repeated word at cut boundary")),
    `Expected junction warning, got: ${JSON.stringify(jPlan.warnings)}`
  );

  // >1200 segments sets truncatedAtSeconds
  const manySpecs = Array.from({ length: 1205 }, (_, i) => ({
    text: `Segment number ${i} unique word${i}.`,
  }));
  const longAnalysis = analyzeDuplicateTakes(buildWordsFromUtterances(manySpecs), {
    language: "en",
  });
  assert(
    typeof longAnalysis.truncatedAtSeconds === "number" && longAnalysis.truncatedAtSeconds > 0,
    "Expected truncatedAtSeconds to be set when segments > 1200"
  );
});

// =========================================================================
// REAL-WORLD HINGLISH YAPPING VIDEO — long unpunctuated runs with many retakes
// (transcript from Harish's test video; word timings estimated: 0.38s per word,
// +0.6s after "।" or ",")
// =========================================================================

const YAPPING_TRANSCRIPT =
  "आपको यापिंग video को बनाते हैं, तो मैं आपको एक बाहरी चीज़ दिखाता हूँ। मैं एक एप डेवलप कर रहा हूँ, जो आपके यापिंग video को ट्रांस्क्रिप्ट करेगा। लेगा और ट्रांस्क्रिप्ट में तुम्हें option दे देगा कि तुम और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा कि तुम और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा तुम वन click में उसके फिलर और silences को remove कर सकते हो और सिर्फ इतना ही नहीं ऐसा करने वाले बहुत सारे apps है ऐसा करने वाले बहुत सारे apps already market में है बट वो सारे English और International languages को करते है मैं चाहता हूँ कि मैं ये इंडिया के लिए बना हूँ और इसमें सारी Indian languages जैसे की इसमें सारी Indian languages इसमें सारी इंडियन language जैसे की इसमें सारी इंडियन language जैसे की हिंदी, हिंगलेश, माराठी, पंजावी, तेलगू यह सारी चीज़े यह सारी लैंग्वेज़ का सपोर्ट दू और इसमें एक crazy feature और इसमें एक crazy feature feature जो और इसमें क्रेजी feature में डवलप कर रहा हूं जो किसी भी software में यह इसमें क्रेजी feature में इसमें क्रेजी feature जो मैं डवलप कर रहा हूं जो किसी भी software में नहीं है वह है डूब्लिकेट टेक्स का फॉर एग्जांपल आप बात करते करते मल्टिपल टेक्स लेते हो कोई चीज का और उसे edit करने में आपको बहुत मैनवेल एफर्ट करना पड़ता है तो यह वन click में वह सारे डूब्लिकेट टेक्स को और यह वन click में उस फ्री में रिलीज कर दूंगा मैं एम कर रहा हूं कि इस मन्त में मैं यह सॉफ्टर को फ्री में रिलीज कर दूंगा अगर आप भी यह सॉफ्टर use करना चाहते हो तो please फॉलो मी अगर आप भी यह अगर आप भी यह सॉफ्टर use करना और अगर आप चाहते हो कि इसमें मैं कुछ specific features add करो अगर आप चाहते हो कि मैं इसमें कोई specific features add कर दू तो please let me know in the comments peace out";

const YAPPING_EXPECTED_CLEAN =
  "आपको यापिंग video को बनाते हैं, तो मैं आपको एक बाहरी चीज़ दिखाता हूँ। मैं एक एप डेवलप कर रहा हूँ, जो आपके यापिंग video को ट्रांस्क्रिप्ट करेगा। और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा तुम वन click में उसके फिलर और silences को remove कर सकते हो और सिर्फ इतना ही नहीं ऐसा करने वाले बहुत सारे apps already market में है बट वो सारे English और International languages को करते है मैं चाहता हूँ कि मैं ये इंडिया के लिए बना हूँ और इसमें सारी इंडियन language जैसे की हिंदी, हिंगलेश, माराठी, पंजावी, तेलगू यह सारी लैंग्वेज़ का सपोर्ट दू और इसमें क्रेजी feature जो मैं डवलप कर रहा हूं जो किसी भी software में नहीं है वह है डूब्लिकेट टेक्स का फॉर एग्जांपल आप बात करते करते मल्टिपल टेक्स लेते हो कोई चीज का और उसे edit करने में आपको बहुत मैनवेल एफर्ट करना पड़ता है तो यह वन click में वह सारे डूब्लिकेट टेक्स को और यह वन click में उस फ्री में रिलीज कर दूंगा मैं एम कर रहा हूं कि इस मन्त में मैं यह सॉफ्टर को फ्री में रिलीज कर दूंगा अगर आप भी यह सॉफ्टर use करना चाहते हो तो please फॉलो मी अगर आप चाहते हो कि मैं इसमें कोई specific features add कर दू तो please let me know in the comments peace out";

function buildWordsFromRunningText(text: string): Word[] {
  const words: Word[] = [];
  let cursor = 0.5;
  for (const [i, tok] of text.split(/\s+/).filter(Boolean).entries()) {
    words.push({
      id: i,
      text: tok,
      start: Number(cursor.toFixed(3)),
      end: Number((cursor + 0.28).toFixed(3)),
      speaker: 0,
      deleted: false,
    });
    cursor += 0.38 + (/[।,]$/.test(tok) ? 0.6 : 0);
  }
  return words;
}

runTest(
  "REAL 1: Yapping video — restarts, self-corrections and stray word cleaned to the expected transcript",
  () => {
    const words = buildWordsFromRunningText(YAPPING_TRANSCRIPT);
    const analysis = analyzeDuplicateTakes(words, { language: "hinglish" });
    const removal = planDuplicateRemoval(words, analysis);
    const cut = new Set(removal.plan.wordIds);
    const clean = words
      .filter((w) => !cut.has(w.id))
      .map((w) => w.text)
      .join(" ");
    assert(
      clean === YAPPING_EXPECTED_CLEAN,
      `Clean transcript differs:\n${clean}\n---expected---\n${YAPPING_EXPECTED_CLEAN}`
    );
    // Q1: the stray "लेगा" before the first retake goes with it.
    assert(!clean.includes("लेगा"), "Stray word before the first retake must be cut");
    // Q3: the quick self-correction "यह सारी चीज़े → यह सारी लैंग्वेज़" is removed.
    assert(!clean.includes("चीज़े यह"), "Self-correction attempt must be removed");
    // Q2: the garbled half-sentence is NOT auto-removed; it is offered for review.
    assert(
      clean.includes("और यह वन click में उस फ्री में रिलीज कर दूंगा"),
      "Garbled half-sentence must stay until reviewed"
    );
    assert(
      removal.reviewGroups.some((g) => g.takes.some((t) => t.text.includes("यह वन click में उस"))),
      "Garbled half-sentence must be listed under Needs review"
    );
    assert(
      removal.plan.brokenSentenceCount === 0,
      `Expected 0 broken sentences, got ${removal.plan.brokenSentenceCount}`
    );
  }
);

const YAPPING_TRANSCRIPT_2 =
  "यहाँ, अगर आप भी यापिंग वीडियोस बनाते हैं, तो मैं आपको एक बच्चाना दिखाऊं। मैं एक एप प्रवाशन देवलप करता हूँ, जो आपके video को ट्रांस्क्रिप्ट करेगा। और ट्रांस्क्रिप्ट में तुम्हें option दे देगा कि तुम और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा इसमें सारी इंडियल language जैसे की हिंदी, हिंगलेश, माराठी, पंजावी, तेलगू ये सारी चीजे ये सारी लैंग्वेजेस का सपोर्ट दू और इसमें एक crazy feature जो और इसमें एक crazy feature जो यह वन click में वह सारे डूब्लिकेट टेक्स को और यह वन click में उस सारे डूब्लिकेट टेक्स को आइडेंटिफाई कर देगा और वन click में जो आपका बेस्ट होगा उसको छोड़कर बाकि सारे टेक्स को रिमोग कर देगा अगर आप चाहते कि यह सॉफ्टर आप फ्री में इस्तेमाल करें मैं एम कर रहा हूं कि इस मन्त में मैं यह मैं कर रहा हूं कि इस मन्त में मैं यह सॉफ्टर को फ्री में मैं एम कर रहा हूं कि इस मन्त में यह सॉफ्टर को मैं फ्री में रिलीज कर दूंगा मैं एम कर रहा हूं कि इस मन्त में मैं यह सॉफ्टर को फ्री में रिलीज कर दूंगा अगर आप भी यह सॉफ्टर use करना चाहते हो तो please फॉलो मी अगर आप भी यह अगर आप भी यह सॉफ्टर use करना चाहते हो तो please फॉलो मी पीस आउट अगर आप भी मैं aim कर रहा हूँ कि इस month में मैं ये software release कर दूँगा आप चाहते कि इसमें कोई मैं aim कर रहा हूँ कि इस month में मैं ये मैं aim कर रहा हूँ कि इस month में मैं ये software release कर दूँगा completely free में तो अगर आप चाहते ये software फॉर्टर तो मुझे फॉलो कर लीजिए और अगर आप चाहते हो कि इसमें मैं कुछ स्पेसिफिक फीछर ऐड करो अगर आप चाहते कि मैं इसमें कोई स्पेसिफिक फीछर ऐड कर दूं तो please लेट मी नो इन द comment पीछाओ अ";

const YAPPING_EXPECTED_CLEAN_2 =
  "यहाँ, अगर आप भी यापिंग वीडियोस बनाते हैं, तो मैं आपको एक बच्चाना दिखाऊं। मैं एक एप प्रवाशन देवलप करता हूँ, जो आपके video को ट्रांस्क्रिप्ट करेगा। और ट्रांस्क्रिप्ट करने के बाद तुम्हें option दे देगा इसमें सारी इंडियल language जैसे की हिंदी, हिंगलेश, माराठी, पंजावी, तेलगू ये सारी लैंग्वेजेस का सपोर्ट दू और इसमें एक crazy feature जो यह वन click में उस सारे डूब्लिकेट टेक्स को आइडेंटिफाई कर देगा और वन click में जो आपका बेस्ट होगा उसको छोड़कर बाकि सारे टेक्स को रिमोग कर देगा अगर आप चाहते कि यह सॉफ्टर आप फ्री में इस्तेमाल करें अगर आप भी यह सॉफ्टर use करना चाहते हो तो please फॉलो मी पीस आउट मैं aim कर रहा हूँ कि इस month में मैं ये software release कर दूँगा completely free में तो अगर आप चाहते ये software फॉर्टर तो मुझे फॉलो कर लीजिए और अगर आप चाहते कि मैं इसमें कोई स्पेसिफिक फीछर ऐड कर दूं तो please लेट मी नो इन द comment पीछाओ अ";

runTest(
  "REAL 2: Yapping video, second transcription — dropped words, 'और'-joined restarts and long outro repeats",
  () => {
    const words = buildWordsFromRunningText(YAPPING_TRANSCRIPT_2);
    const analysis = analyzeDuplicateTakes(words, { language: "hinglish" });
    const removal = planDuplicateRemoval(words, analysis);
    const cut = new Set(removal.plan.wordIds);
    const clean = words
      .filter((w) => !cut.has(w.id))
      .map((w) => w.text)
      .join(" ");
    assert(
      clean === YAPPING_EXPECTED_CLEAN_2,
      `Clean transcript differs:\n${clean}\n---expected---\n${YAPPING_EXPECTED_CLEAN_2}`
    );
    // The release line, said 4 times in Devanagari ("एम… मन्त… रिलीज") and
    // again later in Latin ("aim… month… release… completely free"), collapses
    // to the last full take (keep-later rule, cross-script loanword match).
    assert(!clean.includes("मन्त में"), "Earlier release-line takes must all be removed");
    // "यह वन click में वह सारे… और यह वन click में उस सारे…" — first attempt removed.
    assert(!clean.includes("वह सारे डूब्लिकेट टेक्स को और"), "'और'-joined restart must be removed");
    // The final outro take is never cut into. The earlier full take is a retake
    // of it and is removed; only its leftover fragment goes to Needs review.
    assert(
      clean.split("software release कर दूँगा").length - 1 === 1,
      "Outro release line must remain exactly once"
    );
    assert(
      clean.includes("मैं aim कर रहा हूँ कि इस month में मैं ये software release कर दूँगा completely free में"),
      "Final outro take must stay whole"
    );
    // The leftover fragment is said again in full in the closing line, which is kept.
    assert(!clean.includes("आप चाहते कि इसमें कोई मैं"), "Leftover outro fragment must be removed");
    assert(
      clean.includes("अगर आप चाहते कि मैं इसमें कोई स्पेसिफिक फीछर ऐड कर दूं"),
      "Closing line must stay whole"
    );
    assert(
      removal.plan.brokenSentenceCount === 0,
      `Expected 0 broken sentences, got ${removal.plan.brokenSentenceCount}`
    );
  }
);

runTest(
  "PLAYBACK: Remove all duplicates strikes takes through and the player skips them (one undo)",
  () => {
    const words = buildWordsFromRunningText(YAPPING_TRANSCRIPT_2);
    const duration = words[words.length - 1].end + 1;
    useEditorStore.getState().reset();
    useEditorStore.getState().setWords(words);
    useEditorStore.setState({ duration });
    const before = useEditorStore.getState().past.length;
    const analysis = analyzeDuplicateTakes(useEditorStore.getState().words, {
      language: "hinglish",
    });
    const { plan } = planDuplicateRemoval(useEditorStore.getState().words, analysis);
    assert(plan.wordIds.length > 0, "Expected duplicates to remove");
    useEditorStore.getState().removeDuplicateTakeBatch(plan.wordIds);
    const s = useEditorStore.getState();
    assert(s.past.length === before + 1, "Remove all must be exactly one undo step");
    const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
    const removed = new Set(plan.wordIds);
    for (const w of s.words) {
      const mid = (w.start + w.end) / 2;
      if (removed.has(w.id)) {
        // Struck through in the transcript (TranscriptPanel renders cut-out words with line-through)
        assert(isWordCutOut(w, cuts), `Removed word "${w.text}" must render as cut`);
        // and skipped by the player (MediaPreview jumps over cutRangeAt)
        assert(cutRangeAt(mid, cuts) !== null, `Player must skip removed word "${w.text}"`);
      } else {
        assert(!isWordCutOut(w, cuts), `Kept word "${w.text}" must not be cut`);
        assert(cutRangeAt(mid, cuts) === null, `Player must play kept word "${w.text}"`);
      }
    }
    // Text and timings are never changed, only the deleted flag.
    for (let k = 0; k < words.length; k++) {
      const a = words[k];
      const b = s.words[k];
      assert(
        a.id === b.id && a.text === b.text && a.start === b.start && a.end === b.end,
        "Word data must be untouched"
      );
    }
    useEditorStore.getState().undo();
    assert(
      useEditorStore.getState().words.every((w) => !w.deleted),
      "One undo restores every removed take"
    );
    useEditorStore.getState().reset();
  }
);

runTest(
  "RESTART 1: Self-correction swaps the last word of a short attempt -> remove attempt",
  () => {
    const words = buildWordsFromRunningText("यह सारी चीज़े यह सारी लैंग्वेज़ का सपोर्ट दू।");
    const res = analyzeDuplicateTakes(words, { language: "hinglish" });
    assert(res.groups.length === 1, `Expected 1 group, got ${res.groups.length}`);
    const g = res.groups[0];
    assert(
      g.takes[0].text === "यह सारी चीज़े" && g.takes[0].recommendedAction === "remove",
      "Attempt must be removed"
    );
    assert(g.takes[1].recommendedAction === "keep", "Corrected line must be kept");
  }
);

runTest("RESTART 2: Lists and parallel sentences are not restarts", () => {
  for (const text of [
    "पहला point है camera, दूसरा point है lighting और तीसरा point है audio।",
    "मैं आपको बताऊंगा कि camera कैसे set करें और मैं आपको बताऊंगा कि lighting कैसे set करें।",
    "सबसे पहले script लिखो फिर सबसे पहले hook लिखो।",
  ]) {
    const words = buildWordsFromRunningText(text);
    const res = analyzeDuplicateTakes(words, { language: "hinglish" });
    const removed = planDuplicateRemoval(words, res).plan.wordIds.length;
    assert(
      removed === 0,
      `Parallel sentence must not be auto-cut: "${text}" (cut ${removed} words)`
    );
  }
});

runTest(
  "STOPWORDS: list entries match the transcript's normalised form (भी, वह, with, was)",
  () => {
    for (const w of ["भी", "वह", "with", "was", "कुछ", "कोई"]) {
      const tok = normalizeWordForComparison(w, 0, 0).canonicalTokens[0];
      assert(MULTILINGUAL_STOPWORDS.has(tok), `"${w}" (${tok}) must be a stopword`);
    }
  }
);

runTest("PERF 1: planDuplicateRemoval stays fast on a long transcript (12,000+ words)", () => {
  // Runs on the main thread on every edit (panel + toolbar badge), so it must stay near-linear.
  const specs: UtteranceSpec[] = [];
  for (let i = 0; specs.length < 1100; i++) {
    const line =
      i % 9 === 0
        ? `आज हम बात करेंगे topic ${i % 20} के बारे में।`
        : `Point ${i} is about subject ${i % 20} number ${i} and nothing else here.`;
    specs.push({ text: line });
    if (i % 9 === 0) specs.push({ text: line });
  }
  const words = buildWordsFromUtterances(specs);
  const analysis = analyzeDuplicateTakes(words, { language: "hinglish" });
  const t0 = performance.now();
  planDuplicateRemoval(words, analysis);
  const ms = performance.now() - t0;
  assert(words.length > 8000, `Expected a long transcript, got ${words.length} words`);
  assert(
    ms < 250,
    `planDuplicateRemoval took ${ms.toFixed(0)}ms on ${words.length} words (limit 250ms)`
  );
});

runTest("UI SIMPLIFICATION: DuplicateTakesPanel & ImportLanguageDialog structure", () => {
  const dupPanelSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "DuplicateTakesPanel.tsx"),
    "utf8"
  );
  assert(
    dupPanelSrc.includes('data-testid="remove-all-duplicates-button"') &&
      dupPanelSrc.includes('data-testid="restore-removed-duplicates-button"') &&
      dupPanelSrc.includes("Best take") &&
      dupPanelSrc.includes("Needs review") &&
      !dupPanelSrc.includes("Keep this") &&
      !dupPanelSrc.includes("Mark remove") &&
      !dupPanelSrc.includes("Active (") &&
      !dupPanelSrc.includes("Ignored ("),
    "DuplicateTakesPanel must be simplified without Active/Review/Ignored tabs or Keep this / Mark remove buttons"
  );

  const langDialogSrc = fs.readFileSync(
    path.join(process.cwd(), "components", "ImportLanguageDialog.tsx"),
    "utf8"
  );
  assert(
    langDialogSrc.includes("Choose spoken language") &&
      langDialogSrc.includes("Original speech, no translation") &&
      langDialogSrc.includes('role="radiogroup"') &&
      langDialogSrc.includes("LanguageGlyph") &&
      !langDialogSrc.includes(".flag") &&
      langDialogSrc.includes("Start Transcription"),
    "ImportLanguageDialog must use the tile layout with script glyphs, no flags"
  );
});

runTest(
  "Oversized words: a word hiding seconds of speech is flagged, a word with a short pause is not",
  () => {
    const w = (id: number, text: string, start: number, end: number): Word => ({
      id,
      text,
      start,
      end,
      speaker: 0,
      deleted: false,
    });
    const words = [
      w(0, "नमस्ते", 0.2, 0.7),
      w(1, "दोस्तों", 0.7, 1.2),
      w(2, "आज", 1.2, 11.5), // ~10 s: speech Whisper skipped
      w(3, "हम", 11.5, 11.8),
      w(4, "जैसे", 11.8, 14.2), // a word plus an absorbed pause stays under the limit
      w(5, "बात", 14.2, 14.5),
    ];
    const flagged = findOversizedWordCandidates(words);
    assert(
      JSON.stringify(flagged.map((c) => c.start)) === JSON.stringify([1.2]),
      `Only the 10 s word should be flagged, got ${JSON.stringify(flagged.map((c) => c.start))}`
    );
    assert(
      flagged[0].afterText === "हम जैसे बात",
      `afterText context, got "${flagged[0].afterText}"`
    );
  }
);

console.log("\nAll Duplicate Takes detection tests passed!");
