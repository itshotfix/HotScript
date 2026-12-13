import {
  TOUR_STEPS,
  TOUR_STORAGE_KEY,
  hasSeenTour,
  markTourSeen,
  tourStepsFor,
} from "../lib/tour";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

// Seen flag round-trips under the versioned key.
const store = memoryStore();
assert(!hasSeenTour(store), "new user has not seen the tour");
markTourSeen(store);
assert(hasSeenTour(store), "seen after finish/skip");
assert(store.data.get(TOUR_STORAGE_KEY) === "done", "stored under hotscript.tour.v1");

// Broken storage never shows the tour on every upload, and never throws.
const throwing = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("full");
  },
  removeItem: () => {},
};
assert(hasSeenTour(throwing), "unreadable storage counts as seen");
markTourSeen(throwing);
assert(hasSeenTour(null), "no storage counts as seen");

// Regenerate Speech step only when the language is supported.
const withRegen = tourStepsFor({ canRegenerate: true }).map((s) => s.id);
const withoutRegen = tourStepsFor({ canRegenerate: false }).map((s) => s.id);
assert(withRegen.length === 7 && withRegen.includes("regenerate"), "7 steps with regenerate");
assert(withoutRegen.length === 6 && !withoutRegen.includes("regenerate"), "6 steps without");
assert(withRegen[0] === "transcript" && withRegen.at(-1) === "export", "starts at transcript, ends at export");

// Every step has copy and at least one anchor; ids are unique.
const ids = new Set<string>();
for (const step of TOUR_STEPS) {
  assert(step.title.trim() && step.body.trim(), `${step.id} has copy`);
  assert(step.anchors.length > 0, `${step.id} has an anchor`);
  assert(!ids.has(step.id), `${step.id} unique`);
  ids.add(step.id);
}

console.log("tour tests passed");
