import { useMemo } from "react";
import { findAudioSilenceRanges, MIN_AUDIO_SILENCE_S } from "@/lib/audioGaps";
import { findSilenceRanges, MIN_SILENCE_DURATION } from "@/lib/silences";
import { useEditorStore } from "@/lib/store";

/**
 * Silences (and breaths) the "Remove silences" tools would cut. Uses the audio
 * summary when the audio has been decoded, which catches short pauses and
 * breaths the word timestamps hide; falls back to timestamp gaps otherwise.
 */
export function useSilenceRanges() {
  const words = useEditorStore((s) => s.words);
  const duration = useEditorStore((s) => s.duration);
  const manualCuts = useEditorStore((s) => s.manualCuts);
  const frames = useEditorStore((s) => s.audioFrames);
  const ranges = useMemo(
    () =>
      frames
        ? findAudioSilenceRanges(words, duration, frames, manualCuts)
        : findSilenceRanges(words, duration, manualCuts),
    [words, duration, manualCuts, frames]
  );
  return { ranges, minSeconds: frames ? MIN_AUDIO_SILENCE_S : MIN_SILENCE_DURATION };
}
