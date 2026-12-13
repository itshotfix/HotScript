/**
 * Pure consumer-facing progress mapping and interpolation helpers for
 * transcription. Keeps UI text strictly non-technical and ensures progress
 * never falsely reports 100% before words reach the editor.
 */

export const USER_TRANSCRIBING_VIDEO = "Transcribing your video";
export const USER_TRANSCRIBING_AUDIO = "Transcribing your audio";
export const USER_TRANSCRIPTION_COMPLETE = "Transcript ready";
export const USER_TRANSCRIPTION_FAILED_TITLE = "Transcription couldn't be completed.";
export const USER_TRANSCRIPTION_FAILED_BODY =
  "Please try again. If the problem continues, restart HotScript.";

/** Map internal audio preparation/extraction stages into 0.02..0.14. */
export function mapExtractionStageProgress(isStaging = false): number {
  return isStaging ? 0.04 : 0.1;
}

/**
 * Map a backend transcription progress ratio (`0..1` or `null`) into the
 * user-visible range `0.15..0.96` so `0.97..0.99` reflect post-processing/import
 * and `100%` (`1.0`) appears strictly after editor readiness.
 */
export function mapBackendTranscriptionProgress(rawValue: number | null): number {
  if (rawValue === null || !Number.isFinite(rawValue)) return 0.18;
  const clamped = Math.max(0, Math.min(1, rawValue));
  return 0.15 + clamped * 0.81;
}

/**
 * Smoothly advance displayed progress (`0..0.99`) toward the actual reported
 * `target`, never faking forward creep ahead of real pipeline progress and
 * never pinning artificially at 92%.
 */
export function nextInterpolatedProgress(
  current: number,
  target: number,
  maxPending = 0.99
): number {
  const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.min(maxPending, current)) : 0;
  const safeTarget = Number.isFinite(target)
    ? Math.max(safeCurrent, Math.min(maxPending, target))
    : safeCurrent;
  if (safeTarget > safeCurrent) {
    const step = Math.max(0.004, (safeTarget - safeCurrent) * 0.25);
    return Math.min(maxPending, Math.min(safeTarget, safeCurrent + step));
  }
  return safeCurrent;
}

/** Integer percentage (`0..99` while busy, `100` only when completed). */
export function formatTranscriptionPercent(ratio: number, completed = false): number {
  if (completed) return 100;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(99, Math.round(ratio * 100)));
}
