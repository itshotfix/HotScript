"use client";

import { useMemo } from "react";
import { getCutRanges } from "@/lib/edits";
import { memoizeLast } from "@/lib/memoizeLast";
import { useEditorStore } from "@/lib/store";

/** Shared by every caller: six components read cut ranges after each edit. */
const sharedCutRanges = memoizeLast(getCutRanges);

export function useCutRanges() {
  const words = useEditorStore((s) => s.words);
  const manualCuts = useEditorStore((s) => s.manualCuts);
  const duration = useEditorStore((s) => s.duration);
  return useMemo(
    () => sharedCutRanges(words, duration, manualCuts),
    [words, duration, manualCuts]
  );
}
