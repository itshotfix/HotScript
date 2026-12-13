/**
 * First-run feature tour: which steps exist, when each applies, and whether
 * this browser / desktop install has already seen it.
 *
 * "Seen" is a plain localStorage flag. There are no accounts, so a new user
 * means a new browser profile or a fresh desktop install. Bump the version in
 * the key to show a future tour to people who saw this one.
 *
 * The copy is English only for now (like the Duplicate Takes panel); moving it
 * into the i18n catalogs means adding every key to all 13 locales.
 */

import { create } from "zustand";

export const TOUR_STORAGE_KEY = "hotscript.tour.v1";
const SEEN_VALUE = "done";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** True once the tour was finished or skipped here. Unreadable storage counts
 *  as seen, so a broken private-mode store never shows the tour every time. */
export function hasSeenTour(store: StorageLike | null = storage()): boolean {
  if (!store) return true;
  try {
    return store.getItem(TOUR_STORAGE_KEY) === SEEN_VALUE;
  } catch {
    return true;
  }
}

export function markTourSeen(store: StorageLike | null = storage()): void {
  if (!store) return;
  try {
    store.setItem(TOUR_STORAGE_KEY, SEEN_VALUE);
  } catch {
    // Storage full or blocked: the tour may show again, which is harmless.
  }
}

/** Value of the `data-tour` attribute a step spotlights. */
export type TourAnchor =
  | "transcript"
  | "transcript-header"
  | "tools"
  | "duplicates"
  | "timeline"
  | "settings"
  | "export";

export type TourStep = {
  id: string;
  /** First anchor found in the page wins; none found centres the card. */
  anchors: TourAnchor[];
  title: string;
  body: string;
  /** Leave the step out when this returns false. */
  when?: (ctx: TourContext) => boolean;
};

export type TourContext = {
  /** Regenerate Speech supports the project's spoken language. */
  canRegenerate: boolean;
};

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "transcript",
    anchors: ["transcript"],
    title: "Edit video like a document",
    body: "Your transcript appears here. Select words and press Delete to cut them from the video. Click any word to jump to it.",
  },
  {
    id: "tools",
    anchors: ["tools", "transcript-header"],
    title: "Clean up in one click",
    body: "Tools removes ums, uhs and long pauses. Cuts show with a red line, and anything cut can be brought back.",
  },
  {
    id: "duplicates",
    anchors: ["duplicates", "transcript-header"],
    title: "Keep your best take (Beta)",
    body: "Said a line more than once? Duplicates finds the repeats, marks them in violet, and lets you keep the best take.",
  },
  {
    id: "regenerate",
    anchors: ["transcript"],
    title: "Fix a line without re-recording (Beta)",
    body: "Select a sentence and choose Regenerate. Type the new words and they are spoken in your voice.",
    when: (ctx) => ctx.canRegenerate,
  },
  {
    id: "timeline",
    anchors: ["timeline"],
    title: "Fine-tune on the timeline",
    body: "Press S to split at the playhead, drag a clip's edges to trim it, and change the speed of any clip.",
  },
  {
    id: "settings",
    anchors: ["settings"],
    title: "Make it yours",
    body: "Light or dark mode, app language, your own filler words, and Report an issue. You can replay this tour here too.",
  },
  {
    id: "export",
    anchors: ["export"],
    title: "Export when you're ready",
    body: "Your video is made on your computer and never uploaded.",
  },
];

export function tourStepsFor(ctx: TourContext): TourStep[] {
  return TOUR_STEPS.filter((step) => !step.when || step.when(ctx));
}

/** First anchor element present in `root`, or null (card shows centred). */
export function findTourAnchor(
  step: TourStep,
  root: ParentNode = document
): HTMLElement | null {
  for (const anchor of step.anchors) {
    const el = root.querySelector<HTMLElement>(`[data-tour="${anchor}"]`);
    if (el && el.getClientRects().length > 0) return el;
  }
  return null;
}

type TourState = {
  open: boolean;
  start: () => void;
  /** Finish or Skip: closes and remembers it was seen. */
  complete: () => void;
  /** Interrupted (failure, project closed): closes without remembering. */
  dismiss: () => void;
};

export const useTourStore = create<TourState>((set) => ({
  open: false,
  start: () => set({ open: true }),
  complete: () => {
    markTourSeen();
    set({ open: false });
  },
  dismiss: () => set({ open: false }),
}));
