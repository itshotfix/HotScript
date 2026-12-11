"use client";

import { useEffect, useMemo, useState } from "react";
import { useCutRanges } from "./useCutRanges";
import {
  getCustomFillersVersion,
  loadCustomFillers,
  subscribeCustomFillers,
} from "@/lib/customFillers";
import {
  detectFillerCandidates,
  type FillerCandidate,
  type FillerDetectionResult,
} from "@/lib/fillers";
import { withAcousticFillers } from "@/lib/audioGaps";
import { useEditorStore } from "@/lib/store";

export interface FillerDetectionHookResult extends FillerDetectionResult {
  /** Active word-level confirmed candidate keyed by Word.id. */
  confirmedByWordId: Map<number, FillerCandidate>;
  /** Active word-level possible candidate keyed by Word.id. */
  possibleByWordId: Map<number, FillerCandidate>;
  /** Active untranscribed acoustic-gap candidates in chronological order. */
  acousticGaps: FillerCandidate[];
}

/**
 * Memoized reactive multi-pass filler detection hook.
 * Only recomputes when transcript words, active cuts, language, or personal /
 * project filler rules change — never on playhead `currentTime` ticks.
 */
export function useFillerDetection(): FillerDetectionHookResult {
  const words = useEditorStore((s) => s.words);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const vadUntranscribed = useEditorStore((s) => s.untranscribedCandidates);
  const audioFrames = useEditorStore((s) => s.audioFrames);
  const duration = useEditorStore((s) => s.duration);
  const prolongations = useEditorStore((s) => s.prolongationCandidates);
  const aiProposals = useEditorStore((s) => s.aiFillerProposals);
  const projectRules = useEditorStore((s) => s.projectFillerRules);
  const dismissedKeys = useEditorStore((s) => s.dismissedReviewKeys);
  const removedRecords = useEditorStore((s) => s.removedFillerRecords);
  const storePrefsVersion = useEditorStore((s) => s.fillerPrefsVersion);
  const cuts = useCutRanges();

  const [customVersion, setCustomVersion] = useState(() =>
    getCustomFillersVersion()
  );

  useEffect(() => {
    return subscribeCustomFillers(() => {
      setCustomVersion(getCustomFillersVersion());
    });
  }, []);

  const customEntries = useMemo(() => {
    void customVersion;
    void storePrefsVersion;
    return loadCustomFillers();
  }, [customVersion, storePrefsVersion]);

  // Short "uh"/"हम्म" sounds no word covers, found in the audio itself, join
  // the transcription-time candidates for review.
  const untranscribed = useMemo(
    () => withAcousticFillers(words, duration, audioFrames, vadUntranscribed),
    [words, duration, audioFrames, vadUntranscribed]
  );

  return useMemo(() => {
    const result = detectFillerCandidates({
      words,
      transcriptLanguage,
      customEntries,
      projectRules,
      untranscribed,
      prolongations,
      aiProposals,
      cuts,
      dismissedKeys,
      removedRecords,
    });

    const confirmedByWordId = new Map<number, FillerCandidate>();
    for (const c of result.confirmedActive) {
      for (const id of c.wordIds) {
        if (!confirmedByWordId.has(id)) confirmedByWordId.set(id, c);
      }
    }

    const possibleByWordId = new Map<number, FillerCandidate>();
    const acousticGaps: FillerCandidate[] = [];
    for (const c of result.possibleActive) {
      if (c.source === "acoustic-gap" && c.wordIds.length === 0) {
        acousticGaps.push(c);
      } else {
        for (const id of c.wordIds) {
          if (!possibleByWordId.has(id)) possibleByWordId.set(id, c);
        }
      }
    }

    return {
      ...result,
      confirmedByWordId,
      possibleByWordId,
      acousticGaps,
    };
  }, [
    words,
    transcriptLanguage,
    customEntries,
    projectRules,
    untranscribed,
    prolongations,
    aiProposals,
    cuts,
    dismissedKeys,
    removedRecords,
  ]);
}
