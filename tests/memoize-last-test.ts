import { memoizeLast } from "../lib/memoizeLast";
import { getCutRanges } from "../lib/edits";
import type { Word } from "../lib/types";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

let calls = 0;
const add = memoizeLast((a: number, b: number) => {
  calls++;
  return { sum: a + b };
});
const first = add(1, 2);
assert(add(1, 2) === first && calls === 1, "same arguments reuse the result");
assert(add(1, 3).sum === 4 && calls === 2, "a changed argument recomputes");
assert(add(1, 2) !== first && calls === 3, "only the last call is remembered");

// Several components reading cut ranges for one store snapshot share one array.
const words: Word[] = [
  { id: 0, text: "a", start: 0, end: 1, speaker: 0, deleted: false },
  { id: 1, text: "b", start: 1, end: 2, speaker: 0, deleted: true },
];
const manualCuts: never[] = [];
const shared = memoizeLast(getCutRanges);
const r1 = shared(words, 3, manualCuts);
assert(shared(words, 3, manualCuts) === r1, "same snapshot, same cut-range array");
const edited = words.map((w) => (w.id === 0 ? { ...w, deleted: true } : w));
assert(shared(edited, 3, manualCuts) !== r1, "an edit produces new cut ranges");

console.log("ALL MEMOIZE-LAST TESTS PASSED");
