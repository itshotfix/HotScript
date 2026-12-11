/**
 * Tests for Personal Filler Dictionary & Built-in Lexicon separation,
 * Tool Drawer state preservation without Notes, and safe preservation of
 * legacy user-created Notes data during migration.
 *
 * Run: npx tsx tests/notes-dictionary-test.ts
 */

import fs from "node:fs";
import path from "node:path";
import {
  addCustomFiller,
  createCustomFillerEntry,
  loadCustomFillers,
  removeCustomFiller,
  resetCustomFillersForTest,
  updateCustomFiller,
} from "../lib/customFillers";
import { BUILTIN_LEXICON } from "../lib/lexicon";
import {
  addGlobalNote,
  loadGlobalNotes,
  resetGlobalNotesForTest,
} from "../lib/notes";
import { useEditorStore } from "../lib/store";
import type { Word } from "../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

// Lightweight localStorage mock for Node test execution
function installStorageMock() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  (globalThis as unknown as { window?: { localStorage: typeof mockStorage } }).window = {
    localStorage: mockStorage,
  };
  return store;
}

const rawStore = installStorageMock();

// 1. Notes UI removed from editor without deleting legacy user Notes data
assert(
  !fs.existsSync(path.join(process.cwd(), "components", "NotesPanel.tsx")),
  "components/NotesPanel.tsx must be removed"
);
for (const rel of [
  "components/EditorToolDrawer.tsx",
  "components/TranscriptPanel.tsx",
]) {
  const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
  assert(
    !src.includes("NotesPanel") && !src.includes('"notes"') && !src.includes("StickyNote"),
    `${rel} must contain no Notes UI references`
  );
}
const editorDrawerSrc = fs.readFileSync(
  path.join(process.cwd(), "components/EditorToolDrawer.tsx"),
  "utf8"
);
assert(
  !editorDrawerSrc.includes("Fillers") && !editorDrawerSrc.includes("FillersToolPanel"),
  "EditorToolDrawer.tsx must not render a Fillers tab"
);

// Pre-existing global & project notes survive store operations and resets cleanly
resetGlobalNotesForTest([]);
const legacyGlobalNote = addGlobalNote({
  content: "Keep energy high in intro",
});
assert(rawStore.has("hotscript.scriptNotes.v1"), "Legacy global notes stay in localStorage");
assert(
  loadGlobalNotes().length === 1 && loadGlobalNotes()[0].id === legacyGlobalNote.id,
  "Legacy global notes remain readable via backward-compatible reader"
);

useEditorStore.getState().reset();

const sampleWords: Word[] = [
  { id: 10, text: "आज", start: 1.2, end: 1.5, speaker: 0, deleted: false },
  { id: 11, text: "हम", start: 1.55, end: 1.8, speaker: 0, deleted: false },
  { id: 12, text: "वीडियो", start: 1.85, end: 2.3, speaker: 0, deleted: false },
];
useEditorStore.setState({
  words: sampleWords,
  duration: 10,
  status: "ready",
  selectedWordIds: [10, 11, 12],
  currentTime: 1.85,
  scriptNotes: [
    {
      id: "legacy-project-note",
      content: "Legacy timestamp note",
      scope: "project",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
});

// Switching tools to duplicates preserves selection, playhead & legacy notes
useEditorStore.getState().setActiveToolPanel("duplicates");
assert(
  useEditorStore.getState().duplicatePanelOpen === true,
  "activeToolPanel='duplicates' keeps duplicatePanelOpen synced"
);
useEditorStore.getState().setActiveToolPanel(null);
assert(
  useEditorStore.getState().selectedWordIds.length === 3 &&
    useEditorStore.getState().currentTime === 1.85,
  "Switching and closing tool panels preserves transcript selection and playhead"
);
assert(
  useEditorStore.getState().scriptNotes.length === 1 &&
    useEditorStore.getState().scriptNotes[0].id === "legacy-project-note",
  "Project scriptNotes preserved untouched in store"
);

// 2. Personal Filler Rules vs Built-in Lexicon + Project Rule Edit
resetCustomFillersForTest([]);
const f1 = addCustomFiller({
  expression: "मतलब,",
  language: "hinglish",
  scope: "hinglish",
  note: "Speaker habit before punchline",
});
assert(f1.normalized === "मतलब", `Expected normalized 'मतलब', got '${f1.normalized}'`);

const f1Updated = addCustomFiller({
  expression: "मतलब",
  language: "hinglish",
  scope: "hinglish",
  note: "Updated pet phrase note",
});
assert(loadCustomFillers().length === 1, "Duplicate filler does not create duplicate row");
assert(f1Updated.note === "Updated pet phrase note", "Re-adding updates note field");

const editedFiller = updateCustomFiller(f1.id, {
  expression: "दरअसल",
  scope: "any",
  note: "Edited Hinglish connector",
});
assert(
  editedFiller?.normalized === "दरअसल" &&
    editedFiller.scope === "any" &&
    editedFiller.note === "Edited Hinglish connector",
  "Custom filler edit updates expression, scope, and note"
);

const pRule = createCustomFillerEntry({
  expression: "basically,",
  language: "hinglish",
  scope: "project",
  note: "Intro crutch word",
});
assert(pRule.normalized === "basically", "Project rule normalizes trailing punctuation");
useEditorStore.getState().addProjectFillerRule(pRule);
const pRuleEdited = useEditorStore.getState().updateProjectFillerRule(pRule.id, {
  expression: "literally",
  note: "Updated project rule note",
});
assert(
  pRuleEdited?.normalized === "literally" &&
    pRuleEdited.note === "Updated project rule note",
  "Project filler rule supports editing expression and note"
);

assert(BUILTIN_LEXICON.length > 0, "Built-in lexicon present");
assert(
  loadCustomFillers().every((c) => c.source === "user" || c.source === "learned"),
  "Personal filler entries carry user/learned source separately from built-in lexicon"
);
assert(removeCustomFiller(f1.id) === true, "Custom filler deleted");

resetCustomFillersForTest([]);
resetGlobalNotesForTest([]);
useEditorStore.getState().reset();

console.log("All Notes removal, preservation & Personal Dictionary tests passed!");
