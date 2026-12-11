"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  Layers,
  Play,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  planDuplicateRemoval,
  planSafeDuplicateCuts,
  type DuplicateTake,
  type DuplicateTakeAnalysis,
  type DuplicateTakeGroup,
} from "@/lib/duplicateTakes";
import { useEditorStore } from "@/lib/store";
import { useI18n } from "./I18nProvider";

interface DuplicateTakesPanelProps {
  analysis: DuplicateTakeAnalysis | null;
  analyzing: boolean;
  onClose: () => void;
  /** True when rendered inside the docked EditorToolDrawer. */
  embedded?: boolean;
}

function formatTs(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const tenths = Math.floor((s % 1) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m} min ${s} s`;
}

/**
 * Duplicate Takes review.
 *
 * One primary action ("Remove all duplicates") cuts every confirmed duplicate
 * in a single undo step. Removed takes are ordinary deleted words, so they are
 * struck through in the transcript and skipped on the timeline during
 * playback, exactly like removed filler words. Groups the engine is not sure
 * about are listed under "Needs review" and are never cut automatically.
 */
export default function DuplicateTakesPanel({
  analysis,
  analyzing,
  onClose,
  embedded = false,
}: DuplicateTakesPanelProps) {
  const { t: translate } = useI18n();
  const words = useEditorStore((s) => s.words);
  const seekTo = useEditorStore((s) => s.seekTo);
  const setSelectedWords = useEditorStore((s) => s.setSelectedWords);
  const removedDuplicateWordIds = useEditorStore(
    (s) => s.removedDuplicateWordIds
  );
  const ignoredDuplicateGroupIds = useEditorStore(
    (s) => s.ignoredDuplicateGroupIds
  );
  const ignoreDuplicateGroup = useEditorStore((s) => s.ignoreDuplicateGroup);
  const restoreDuplicateGroup = useEditorStore((s) => s.restoreDuplicateGroup);
  const removeDuplicateTakeBatch = useEditorStore(
    (s) => s.removeDuplicateTakeBatch
  );
  const restoreDuplicateTakeBatch = useEditorStore(
    (s) => s.restoreDuplicateTakeBatch
  );
  const undo = useEditorStore((s) => s.undo);

  const [toast, setToast] = useState<{ text: string; undoable: boolean } | null>(
    null
  );

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(id);
  }, [toast]);

  const wordDeletedSet = useMemo(() => {
    const s = new Set<number>();
    for (const w of words) {
      if (w.deleted) s.add(w.id);
    }
    return s;
  }, [words]);

  const restorableDuplicateCount = useMemo(
    () => removedDuplicateWordIds.filter((id) => wordDeletedSet.has(id)).length,
    [removedDuplicateWordIds, wordDeletedSet]
  );

  const {
    confirmedGroups,
    reviewGroups,
    takesToRemove: duplicateTakesToRemove,
    plan: safePlan,
  } = useMemo(() => planDuplicateRemoval(words, analysis), [words, analysis]);
  const wordIdsToRemove = safePlan.wordIds;

  const wordById = useMemo(() => {
    const map = new Map<number, (typeof words)[number]>();
    for (const w of words) map.set(w.id, w);
    return map;
  }, [words]);

  const secondsSaved = useMemo(() => {
    let total = 0;
    for (const id of wordIdsToRemove) {
      const w = wordById.get(id);
      if (w) total += Math.max(0, w.end - w.start);
    }
    return total;
  }, [wordIdsToRemove, wordById]);

  const absorbedWordsByTakeId = useMemo(() => {
    const map = new Map<string, string[]>();
    if (safePlan.expandedWordIds.length === 0) return map;
    const expandedSet = new Set(safePlan.expandedWordIds);
    const active = words.filter((w) => !w.deleted);
    const indexById = new Map<number, number>();
    active.forEach((w, idx) => indexById.set(w.id, idx));

    for (const dup of duplicateTakesToRemove) {
      if (dup.wordIds.length === 0) continue;
      const firstIdx = indexById.get(dup.wordIds[0]);
      const lastIdx = indexById.get(dup.wordIds[dup.wordIds.length - 1]);
      const extra: string[] = [];
      if (firstIdx !== undefined) {
        let i = firstIdx - 1;
        while (i >= 0 && expandedSet.has(active[i].id)) {
          extra.unshift(active[i].text);
          i--;
        }
      }
      if (lastIdx !== undefined) {
        let i = lastIdx + 1;
        while (i < active.length && expandedSet.has(active[i].id)) {
          extra.push(active[i].text);
          i++;
        }
      }
      if (extra.length > 0) map.set(dup.id, extra);
    }
    return map;
  }, [safePlan.expandedWordIds, words, duplicateTakesToRemove]);

  const jumpToTake = (take: DuplicateTake) => {
    setSelectedWords(take.wordIds.filter((id) => !wordDeletedSet.has(id)));
    seekTo(take.start);
  };

  /** Jump to the take and play it (playback skips anything already removed). */
  const stopTakeWatchRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopTakeWatchRef.current?.(), []);

  /**
   * Jump to the take, play it and pause at its end. The watch ends early if
   * the user pauses or seeks away (playback skips anything already removed).
   */
  const playTake = (take: DuplicateTake) => {
    stopTakeWatchRef.current?.();
    seekTo(take.start);
    const store = useEditorStore.getState();
    const media = store.videoEl;
    if (!media) return;
    if (media.paused) store.togglePlayback();
    let raf = 0;
    let inside = false; // only pause once playback was seen inside the take
    const stop = () => {
      cancelAnimationFrame(raf);
      if (stopTakeWatchRef.current === stop) stopTakeWatchRef.current = null;
    };
    const tick = () => {
      const t = media.currentTime;
      if (media.paused || t < take.start - 0.5 || t > take.end + 1) return stop();
      if (t < take.end) inside = true;
      else if (!inside) return stop(); // take already removed: playback skipped past it
      else {
        useEditorStore.getState().togglePlayback();
        return stop();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    stopTakeWatchRef.current = stop;
  };

  const removeWithToast = (wordIds: number[], takeCount: number) => {
    if (wordIds.length === 0) return;
    const removedWords = removeDuplicateTakeBatch(wordIds);
    if (removedWords > 0) {
      setToast({
        text: `${takeCount} ${takeCount === 1 ? "duplicate" : "duplicates"} removed — struck through in the transcript and skipped on playback.`,
        undoable: true,
      });
    }
  };

  const handleRemoveAllDuplicates = () => {
    removeWithToast(wordIdsToRemove, duplicateTakesToRemove.length);
  };

  /** Remove the duplicates of one group only (same safe-cut rules, one undo step). */
  const handleRemoveGroup = (group: DuplicateTakeGroup, duplicates: DuplicateTake[]) => {
    const candidate = duplicates.flatMap((d) => d.wordIds.filter((id) => !wordDeletedSet.has(id)));
    const keep = new Set<number>();
    for (const t of group.takes) {
      if (t.recommendedAction !== "remove") for (const id of t.wordIds) keep.add(id);
    }
    const plan = planSafeDuplicateCuts(words, candidate, keep);
    removeWithToast(plan.wordIds, duplicates.length);
  };

  /** Cut one take from a review group — the user's own decision. */
  const handleCutReviewTake = (group: DuplicateTakeGroup, take: DuplicateTake) => {
    const keep = new Set<number>();
    for (const t of group.takes) {
      if (t.id !== take.id) for (const id of t.wordIds) keep.add(id);
    }
    const candidate = take.wordIds.filter((id) => !wordDeletedSet.has(id) && !keep.has(id));
    const plan = planSafeDuplicateCuts(words, candidate, keep);
    removeWithToast(plan.wordIds, 1);
  };

  const handleSkipGroup = (groupId: string) => {
    ignoreDuplicateGroup(groupId);
    setToast({ text: "Group skipped — it won't be removed.", undoable: false });
  };

  const handleBringBackSkipped = () => {
    for (const id of ignoredDuplicateGroupIds) restoreDuplicateGroup(id);
  };

  const handleRestoreRemovedDuplicates = () => {
    const restoredWords = restoreDuplicateTakeBatch();
    if (restoredWords > 0) {
      setToast({
        text: `Restored ${restoredWords} duplicate ${restoredWords === 1 ? "word" : "words"}.`,
        undoable: true,
      });
    }
  };

  const nothingFound =
    confirmedGroups.length === 0 && reviewGroups.length === 0;

  const headline =
    duplicateTakesToRemove.length > 0
      ? `${duplicateTakesToRemove.length} duplicate ${duplicateTakesToRemove.length === 1 ? "take" : "takes"} found`
      : restorableDuplicateCount > 0
        ? "Duplicates removed"
        : nothingFound
          ? "No duplicate takes detected"
          : `${reviewGroups.length} ${reviewGroups.length === 1 ? "group needs" : "groups need"} manual review`;

  const detailParts: string[] = [];
  if (duplicateTakesToRemove.length > 0) {
    detailParts.push(
      `${confirmedGroups.length} ${confirmedGroups.length === 1 ? "group" : "groups"} · saves ${formatSeconds(secondsSaved)}`
    );
  }
  if (duplicateTakesToRemove.length > 0 && reviewGroups.length > 0) {
    detailParts.push(`${reviewGroups.length} to review`);
  }
  if (analysis?.truncatedAtSeconds) {
    detailParts.push(
      `checked the first ${Math.max(1, Math.round(analysis.truncatedAtSeconds / 60))} minutes`
    );
  }
  const detailLine = detailParts.join(" · ");

  return (
    <div
      data-testid="duplicate-takes-panel"
      className="flex min-h-0 flex-1 flex-col bg-white dark:bg-neutral-900"
    >
      {!embedded && (
        <div className="flex items-center justify-between border-b border-neutral-200/80 px-4 py-2.5 dark:border-neutral-800">
          <div className="flex items-center gap-2">
            <Layers size={14} className="text-[#6E56CF] dark:text-[#8E7CFF]" />
            <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
              Duplicate Takes
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close duplicate takes panel"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Summary & primary action */}
      <div className="space-y-2.5 border-b border-neutral-200/80 px-3.5 py-3 dark:border-neutral-800">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p
              data-testid="duplicate-summary"
              className="text-xs font-semibold text-neutral-800 dark:text-neutral-100"
            >
              {headline}
            </p>
            {detailLine && (
              <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                {detailLine}
              </p>
            )}
          </div>
          {analyzing && (
            <span className="shrink-0 text-[11px] text-neutral-400">Analyzing…</span>
          )}
        </div>

        {duplicateTakesToRemove.length > 0 && (
          <div
            data-testid="duplicate-stats"
            className="grid grid-cols-3 gap-1.5"
          >
            <StatTile
              value={String(duplicateTakesToRemove.length)}
              label={duplicateTakesToRemove.length === 1 ? "duplicate" : "duplicates"}
              tone="violet"
            />
            <StatTile value={formatSeconds(secondsSaved)} label="saved" />
            <StatTile
              value={String(reviewGroups.length)}
              label="Needs review"
              tone={reviewGroups.length > 0 ? "amber" : undefined}
            />
          </div>
        )}

        <p className="text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
          {translate("duplicates.betaNote")}
        </p>

        {safePlan.warnings.length > 0 && (
          <p
            data-testid="duplicate-plan-warning"
            className="text-[11px] text-amber-700 dark:text-amber-400"
          >
            {safePlan.warnings[0]}
          </p>
        )}

        <div className="flex flex-col gap-1.5">
          {duplicateTakesToRemove.length > 0 && (
            <button
              type="button"
              data-testid="remove-all-duplicates-button"
              onClick={handleRemoveAllDuplicates}
              className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full bg-neutral-950 px-4 text-[13px] font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-50 dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              <Trash2 size={13} />
              <span>
                Remove all duplicates ({duplicateTakesToRemove.length})
              </span>
            </button>
          )}

          {restorableDuplicateCount > 0 && (
            <button
              type="button"
              data-testid="restore-removed-duplicates-button"
              onClick={handleRestoreRemovedDuplicates}
              className="flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-neutral-200 bg-white px-4 text-xs font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
            >
              <RotateCcw size={12} />
              <span>Restore duplicates</span>
            </button>
          )}
        </div>

        {duplicateTakesToRemove.length > 0 && (
          <p className="text-[10.5px] leading-snug text-neutral-500 dark:text-neutral-400">
            <span className="rounded-sm bg-[#6E56CF]/10 px-0.5 text-[#5746AF] line-through decoration-[#6E56CF] dark:bg-[#6E56CF]/25 dark:text-[#BAA7FF]">
              Violet
            </span>{" "}
            text is what gets cut. After removal it stays struck through in the
            transcript and is skipped on playback. Undo brings it back.
          </p>
        )}

        {toast && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl bg-neutral-950 px-3 py-2 text-[11px] text-white dark:bg-neutral-800"
          >
            <span>{toast.text}</span>
            {toast.undoable && (
              <button
                type="button"
                onClick={() => {
                  undo();
                  setToast(null);
                }}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 font-medium text-white hover:bg-white/25"
              >
                <Undo2 size={10} />
                <span>Undo</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Duplicate groups + Needs review */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
        {nothingFound && (
          <div className="rounded-2xl border border-dashed border-neutral-200 px-4 py-8 text-center dark:border-neutral-800">
            <CheckCircle2 size={18} className="mx-auto mb-1.5 text-emerald-500" />
            <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              No duplicate takes to clean up
            </p>
          </div>
        )}

        {confirmedGroups.map(({ group, bestTake, duplicates }) => {
          const otherKept = group.takes.filter(
            (t) => t.recommendedAction === "needs-review"
          ).length;
          return (
            <div
              key={group.id}
              data-duplicate-group={group.groupNumber}
              className="rounded-2xl border border-neutral-200/80 bg-white p-3 shadow-sm shadow-neutral-950/[0.03] dark:border-neutral-800 dark:bg-neutral-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  Group {group.groupNumber}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleRemoveGroup(group, duplicates)}
                    title="Remove this group's duplicates only"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-neutral-600 transition hover:bg-[#6E56CF]/10 hover:text-[#5746AF] dark:text-neutral-300 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                  >
                    <Trash2 size={11} />
                    <span>Remove</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkipGroup(group.id)}
                    title="Not a duplicate — leave this group alone"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                  >
                    <EyeOff size={11} />
                    <span>Skip</span>
                  </button>
                </div>
              </div>

              <div className="mt-2 space-y-1.5">
                {/* The take that stays */}
                <div className="flex items-start gap-1.5 rounded-xl bg-emerald-500/[0.07] px-2.5 py-2 dark:bg-emerald-400/10">
                  <button
                    type="button"
                    onClick={() => jumpToTake(bestTake)}
                    className="min-w-0 flex-1 cursor-pointer text-left"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 size={11} strokeWidth={2} />
                        Best take · Take {bestTake.indexInGroup + 1}
                      </span>
                      <span className="font-mono text-[10px] text-neutral-400">
                        {formatTs(bestTake.start)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-neutral-800 dark:text-neutral-200">
                      {bestTake.text}
                    </p>
                  </button>
                  <PlayButton onClick={() => playTake(bestTake)} />
                </div>

                {/* The takes that get cut */}
                {duplicates.map((dup) => {
                  const alsoCuts = absorbedWordsByTakeId.get(dup.id);
                  return (
                    <div
                      key={dup.id}
                      className="flex items-start gap-1.5 rounded-xl bg-[#6E56CF]/[0.07] px-2.5 py-2 dark:bg-[#6E56CF]/15"
                    >
                      <button
                        type="button"
                        onClick={() => jumpToTake(dup)}
                        title={dup.explanation}
                        className="min-w-0 flex-1 cursor-pointer text-left"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-semibold text-[#5746AF] dark:text-[#BAA7FF]">
                            Duplicate · Take {dup.indexInGroup + 1}
                          </span>
                          <span className="font-mono text-[10px] text-neutral-400">
                            {formatTs(dup.start)}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-[#5746AF] dark:text-[#BAA7FF] line-through decoration-[#6E56CF] dark:decoration-[#8E7CFF]">
                          {alsoCuts && alsoCuts.length > 0
                            ? `${dup.text} ${alsoCuts.join(" ")}`
                            : dup.text}
                        </p>
                        <p className="mt-1 text-[10.5px] text-neutral-500 dark:text-neutral-400">
                          {dup.explanation}
                        </p>
                      </button>
                      <PlayButton onClick={() => playTake(dup)} />
                    </div>
                  );
                })}

                {otherKept > 0 && (
                  <p className="px-0.5 text-[10.5px] text-neutral-500 dark:text-neutral-400">
                    {otherKept} other {otherKept === 1 ? "take is" : "takes are"} kept
                    because {otherKept === 1 ? "it says" : "they say"} something different.
                  </p>
                )}
              </div>
            </div>
          );
        })}

        {reviewGroups.length > 0 && (
          <div
            data-testid="duplicate-needs-review"
            className="space-y-2 pt-1"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              <AlertTriangle size={12} />
              <span>Needs review ({reviewGroups.length})</span>
            </div>
            <p className="text-[10.5px] text-neutral-500 dark:text-neutral-400">
              Not removed automatically. Play the takes and cut the one you
              don&apos;t want.
            </p>
            {reviewGroups.map((group) => (
              <div
                key={group.id}
                className="rounded-2xl border border-amber-200/80 bg-amber-50/40 px-3 py-2.5 text-xs dark:border-amber-900/40 dark:bg-amber-950/20"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                    Group {group.groupNumber}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSkipGroup(group.id)}
                    title="Not a duplicate — hide this group"
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-neutral-500 transition hover:bg-amber-100/70 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-amber-950/40 dark:hover:text-neutral-100"
                  >
                    <EyeOff size={11} />
                    <span>Skip</span>
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-neutral-600 dark:text-neutral-400">
                  {group.explanation}
                </p>
                <div className="mt-1.5 space-y-1">
                  {group.takes.map((t) => {
                    const suggested = t.id === group.recommendedKeeperId;
                    const removed = t.wordIds.every((id) => wordDeletedSet.has(id));
                    return (
                      <div
                        key={t.id}
                        className="flex items-start gap-1.5 rounded-md border border-amber-200/80 bg-white px-2 py-1.5 dark:border-amber-800/50 dark:bg-neutral-900"
                      >
                        <button
                          type="button"
                          onClick={() => jumpToTake(t)}
                          title={t.explanation}
                          className="min-w-0 flex-1 cursor-pointer text-left"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10.5px]">
                            <span className="font-medium text-neutral-700 dark:text-neutral-200">
                              Take {t.indexInGroup + 1}
                              {suggested && (
                                <span className="ml-1 rounded bg-emerald-100 px-1 py-px text-[9.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  Suggested
                                </span>
                              )}
                            </span>
                            <span className="font-mono text-[10px] text-neutral-400">
                              {formatTs(t.start)}
                            </span>
                          </div>
                          <p
                            className={`mt-0.5 line-clamp-2 text-[11.5px] ${removed ? "text-[#5746AF] line-through decoration-[#6E56CF] dark:text-[#BAA7FF]" : "text-neutral-700 dark:text-neutral-300"}`}
                          >
                            {t.text}
                          </p>
                        </button>
                        <PlayButton onClick={() => playTake(t)} />
                        {!removed && (
                          <button
                            type="button"
                            onClick={() => handleCutReviewTake(group, t)}
                            aria-label={`Cut take ${t.indexInGroup + 1}`}
                            title="Cut this take (Undo brings it back)"
                            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-[#6E56CF]/10 hover:text-[#5746AF] dark:hover:bg-[#6E56CF]/20 dark:hover:text-[#BAA7FF]"
                          >
                            <Scissors size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {ignoredDuplicateGroupIds.length > 0 && (
          <button
            type="button"
            onClick={handleBringBackSkipped}
            className="w-full cursor-pointer rounded-lg px-2 py-1.5 text-center text-[11px] text-neutral-500 transition hover:bg-neutral-50 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            {ignoredDuplicateGroupIds.length} skipped{" "}
            {ignoredDuplicateGroupIds.length === 1 ? "group" : "groups"} · Show again
          </button>
        )}
      </div>
    </div>
  );
}

function PlayButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Play this take"
      title="Play this take"
      className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-800 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
    >
      <Play size={11} />
    </button>
  );
}

/** One figure in the summary row: a large number over a small label. */
function StatTile({
  value,
  label,
  tone,
}: {
  value: string;
  label: string;
  tone?: "violet" | "amber";
}) {
  const valueColor =
    tone === "violet"
      ? "text-[#5746AF] dark:text-[#BAA7FF]"
      : tone === "amber"
        ? "text-amber-700 dark:text-amber-400"
        : "text-neutral-950 dark:text-neutral-50";
  return (
    <div className="rounded-xl border border-neutral-200/80 bg-neutral-50 px-2.5 py-2 dark:border-neutral-800 dark:bg-neutral-950/40">
      <p className={`text-[17px] font-semibold leading-tight tabular-nums tracking-tight ${valueColor}`}>
        {value}
      </p>
      <p className="mt-0.5 truncate text-[10.5px] text-neutral-500 dark:text-neutral-400">
        {label}
      </p>
    </div>
  );
}
