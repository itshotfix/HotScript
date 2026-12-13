"use client";

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ArrowDown,
  ArrowUp,
  ArrowUpFromLine,
  ChevronLast,
  Eye,
  EyeOff,
  Layers,
  Merge,
  Pause,
  Pencil,
  RotateCcw,
  Scissors,
  Sparkles,
  AudioLines,
  VolumeOff,
  X,
  Zap,
} from "lucide-react";
import { FloatingPortal } from "@floating-ui/react";
import { useEditorStore } from "@/lib/store";
import { isDisfluencyPlaceholder } from "@/lib/disfluencies";
import {
  customFillerLanguageForTranscript,
  formatCustomFillerLanguageLabel,
  type CustomFillerLanguage,
} from "@/lib/customFillers";
import { useFillerDetection } from "@/hooks/useFillerDetection";
import { duplicateBadgeCount, planDuplicateRemoval } from "@/lib/duplicateTakes";
import { useDuplicateTakes } from "@/hooks/useDuplicateTakes";
import TranscriptToolsMenu from "./TranscriptToolsMenu";
import { LiveTranscriptPreview } from "./LiveTranscriptPreview";
import {
  isTranscriptFile,
  parseTranscriptFile,
  TRANSCRIPT_ACCEPT,
} from "@/lib/parseTranscript";
import type { Word } from "@/lib/types";
import TranscriptScrollIndicator from "./TranscriptScrollIndicator";
import TranscriptTextLayer from "./TranscriptTextLayer";
import SpeakerLabel, {
  SelectionSpeakerButton,
  SelectionSpeakerPopover,
} from "./SpeakerLabel";
import {
  getActiveSceneBoundaries,
  getKeepRanges,
  isWordCutOut,
  mapSplitsToWords,
  silenceCutsBeforeWords,
} from "@/lib/edits";
import { useTranscriptSelection } from "@/hooks/useTranscriptSelection";
import { useTranscriptPlayheadFollow } from "@/hooks/useTranscriptPlayheadFollow";
import {
  getCachedTranscriptionAudio,
  useTranscriber,
} from "@/hooks/useTranscriber";
import TranscriptionRuntimeDialog from "./TranscriptionRuntimeDialog";
import { VAD_SAMPLE_RATE } from "@/lib/vad";
import { useWordAnchorFloating } from "@/hooks/useWordAnchorFloating";
import { useCutRanges } from "@/hooks/useCutRanges";
import { findActiveWordId, groupWordsBySpeaker } from "@/lib/transcript";
import { isTypingTarget } from "@/lib/keyboard";
import { useI18n } from "./I18nProvider";
import BetaBadge from "./BetaBadge";
import RegenerateSpeechPopover from "./RegenerateSpeechPopover";
import { voiceLanguageFor } from "@/lib/regenerate";
import { localizeRuntimeMessage } from "@/lib/i18n";
import {
  formatTranscriptionPercent,
  nextInterpolatedProgress,
  USER_TRANSCRIBING_AUDIO,
  USER_TRANSCRIBING_VIDEO,
  USER_TRANSCRIPTION_COMPLETE,
  USER_TRANSCRIPTION_FAILED_BODY,
  USER_TRANSCRIPTION_FAILED_TITLE,
} from "@/lib/transcriptionProgress";

const WordSpan = memo(function WordSpan({
  word,
  cutOut,
  active,
  fillerCategory,
  fillerReason,
  duplicatePending = null,
  duplicateCut = false,
  onClick,
}: {
  word: Word;
  /** True when the word is removed from the edited media (deleted or covered by a cut). */
  cutOut: boolean;
  active: boolean;
  fillerCategory: "confirmed" | "possible" | null;
  fillerReason?: string;
  /**
   * While the Duplicate Takes panel is open: "remove" marks words that
   * "Remove all duplicates" will cut, "review" marks takes waiting for review.
   */
  duplicatePending?: "remove" | "review" | null;
  /** Cut by Duplicate Takes (shown in its own colour, not as a plain deletion). */
  duplicateCut?: boolean;
  onClick: (word: Word, el: HTMLElement, altKey: boolean) => void;
}) {
  const { t } = useI18n();
  const placeholder = isDisfluencyPlaceholder(word.text);
  const effectiveCategory = placeholder ? "possible" : fillerCategory;
  // Never render bare U+FFFD replacement symbols as spoken tokens.
  const onlyReplacementGlyph = /^[\uFFFD\s]+$/.test(word.text);
  if (onlyReplacementGlyph) return null;
  const needsReview =
    word.unicodeIssue === "replacement-char" ||
    word.unicodeIssue === "script-review";
  const tooltip =
    needsReview
      ? "Verify spelling — click to correct"
      : fillerReason
        ? `${effectiveCategory === "confirmed" ? "Confirmed filler" : "Possible filler"}: ${fillerReason}`
        : placeholder
          ? t("transcript.hesitation")
          : cutOut && duplicateCut
            ? "Duplicate take — removed"
          : duplicatePending === "remove"
            ? "Duplicate take — still plays until you press Remove all duplicates"
            : duplicatePending === "review"
              ? "Possible duplicate — needs review"
              : word.regenId
                ? "Regenerated voice (Beta)"
              : word.altText
                ? `${word.altText} — Alt+click to switch script`
                : undefined;

  // The trailing space lives inside the span so that selection and deletion
  // highlights are continuous across words instead of breaking at each gap.
  return (
    <span
      data-wid={word.id}
      data-cut={cutOut ? "" : undefined}
      data-placeholder={placeholder ? "" : undefined}
      data-filler-category={effectiveCategory ?? undefined}
      data-duplicate={duplicatePending ?? undefined}
      data-regenerated={word.regenId ? "" : undefined}
      title={tooltip}
      // Alt+click switches script; keep the current text selection so a
      // selected range switches as a whole.
      onMouseDown={(e) => {
        if (e.altKey) e.preventDefault();
      }}
      onClick={(e) => onClick(word, e.currentTarget, e.altKey)}
      className={`py-0.5 cursor-pointer transition-colors duration-75 ${cutOut && duplicateCut
        ? "word-deleted word-dup-cut"
        : cutOut
        ? "word-deleted word-cut"
        : active
          ? "bg-neutral-200/80 text-neutral-900 dark:bg-neutral-700/80 dark:text-neutral-50"
          : placeholder
            ? "italic text-neutral-400 hover:bg-neutral-50 dark:text-neutral-500 dark:hover:bg-neutral-800/60"
            : duplicatePending === "remove"
              ? "word-dup-pending"
              : duplicatePending === "review"
                ? "underline decoration-amber-400 decoration-dotted decoration-2 underline-offset-[3px] text-neutral-800 hover:bg-amber-50 dark:text-neutral-200 dark:decoration-amber-600 dark:hover:bg-amber-950/30"
            : effectiveCategory === "confirmed"
              ? "rounded bg-rose-100/90 px-0.5 text-rose-800 ring-1 ring-rose-300/70 hover:bg-rose-200/70 dark:bg-rose-950/55 dark:text-rose-300 dark:ring-rose-800/70"
              : effectiveCategory === "possible"
                ? "rounded bg-amber-100/90 px-0.5 text-amber-900 ring-1 ring-amber-300/70 hover:bg-amber-200/70 dark:bg-amber-950/45 dark:text-amber-200 dark:ring-amber-700/60"
                : needsReview
                  ? "underline decoration-neutral-400/70 decoration-dotted underline-offset-2 text-neutral-800 hover:bg-neutral-50 dark:text-neutral-200 dark:hover:bg-neutral-800/60"
                  : word.regenId
                    ? "underline decoration-[#6E56CF]/60 decoration-dotted decoration-2 underline-offset-[3px] text-neutral-800 hover:bg-violet-50 dark:text-neutral-200 dark:decoration-[#8E7CFF]/70 dark:hover:bg-violet-950/30"
                  : "text-neutral-800 hover:bg-neutral-50 dark:text-neutral-200 dark:hover:bg-neutral-800/60"
        }`}
    >
      {word.text}{" "}
    </span>
  );
});

/**
 * Descript-style edit boundary: the "|" between two clips created by a split.
 * Click it to join them back together (the inverse of Split / S).
 */
const SplitMarker = memo(function SplitMarker({
  boundaryId,
  onJoin,
}: {
  boundaryId: number;
  onJoin: (id: number) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      title={t("transcript.joinSplit")}
      aria-label={t("transcript.joinClips")}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onJoin(boundaryId)}
      className="group relative mx-0.5 inline-flex h-4 w-2 cursor-pointer select-none items-center justify-center align-middle"
    >
      <span className="h-4 w-0.5 rounded-full bg-neutral-300 transition-colors group-hover:bg-neutral-600 dark:bg-neutral-600 dark:group-hover:bg-neutral-300" />
      <span className="pointer-events-none absolute -top-5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-md bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-white opacity-0 transition-opacity group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-900">
        <Merge size={9} />
        {t("transcript.joinClips")}
      </span>
    </button>
  );
});

/**
 * A removed pause between two kept words: a small struck-through pill in the
 * cut colour, so silence removals read like filler removals in the text.
 */
const SilenceMarker = memo(function SilenceMarker({ seconds }: { seconds: number }) {
  const label = `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  return (
    <span
      data-silence-cut=""
      title={`Silence removed · ${label}`}
      aria-label={`Silence removed, ${label}`}
      className="silence-cut select-none"
    >
      <Pause size={9} strokeWidth={2} aria-hidden />
      {label}
    </span>
  );
});

export default function TranscriptPanel() {
  const { t } = useI18n();
  const words = useEditorStore((s) => s.words);
  const sceneBoundaries = useEditorStore((s) => s.sceneBoundaries);
  const duration = useEditorStore((s) => s.duration);
  const status = useEditorStore((s) => s.status);
  const progress = useEditorStore((s) => s.progress);
  const mediaKind = useEditorStore((s) => s.mediaKind);
  const showDeleted = useEditorStore((s) => s.showDeleted);
  const toggleShowDeleted = useEditorStore((s) => s.toggleShowDeleted);
  const deleteWords = useEditorStore((s) => s.deleteWords);
  const restoreWords = useEditorStore((s) => s.restoreWords);
  const correctWords = useEditorStore((s) => s.correctWords);
  const importWords = useEditorStore((s) => s.importWords);
  const removeSceneBoundary = useEditorStore((s) => s.removeSceneBoundary);
  const selectedWordIds = useEditorStore((s) => s.selectedWordIds);
  const source = useEditorStore((s) => s.source);
  const videoFile = useEditorStore((s) => s.videoFile);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const lastTranscriptionFailure = useEditorStore(
    (s) => s.lastTranscriptionFailure
  );
  const { transcribe, transcribeWithWhisperX } = useTranscriber();
  const [runtimeDialogOpen, setRuntimeDialogOpen] = useState(false);
  const [displayProgress, setDisplayProgress] = useState(0);
  const [showSuccessBanner, setShowSuccessBanner] = useState(false);
  const prevBusyRef = useRef(false);
  const dismissReviewCandidates = useEditorStore((s) => s.dismissReviewCandidates);
  const addTranscriptCustomFiller = useEditorStore(
    (s) => s.addTranscriptCustomFiller
  );
  const undo = useEditorStore((s) => s.undo);
  const playing = useEditorStore((s) => s.playing);
  const ignoredDuplicateGroupIds = useEditorStore(
    (s) => s.ignoredDuplicateGroupIds
  );
  const activeToolPanel = useEditorStore((s) => s.activeToolPanel);
  const setActiveToolPanel = useEditorStore((s) => s.setActiveToolPanel);
  const activeWordId = useEditorStore((s) => findActiveWordId(s.words, s.currentTime));

  const { analysis: duplicateAnalysis } =
    useDuplicateTakes({
      words,
      language: transcriptLanguage,
      ignoredGroupIds: ignoredDuplicateGroupIds,
      enabled: status === "ready",
    });

  // Same number as the panel headline and the drawer badge.
  const activeDuplicateCount = useMemo(
    () => duplicateBadgeCount(words, duplicateAnalysis),
    [words, duplicateAnalysis]
  );

  // Preview of what "Remove all duplicates" will cut, shown in the transcript
  // only while the Duplicate Takes panel is open. Once removed, the words are
  // ordinary deleted words (struck through and skipped on playback).
  const duplicatePendingById = useMemo(() => {
    const map = new Map<number, "remove" | "review">();
    if (activeToolPanel !== "duplicates" || !duplicateAnalysis) return map;
    const { reviewGroups, plan } = planDuplicateRemoval(words, duplicateAnalysis);
    for (const g of reviewGroups) {
      for (const t of g.takes) {
        for (const id of t.wordIds) map.set(id, "review");
      }
    }
    for (const id of plan.wordIds) map.set(id, "remove");
    return map;
  }, [activeToolPanel, words, duplicateAnalysis]);

  const {
    confirmedByWordId,
    possibleByWordId,
  } = useFillerDetection();

  const [askLangSelectionKey, setAskLangSelectionKey] = useState<string | null>(
    null
  );
  const [learnToast, setLearnToast] = useState<{
    text: string;
    undoable: boolean;
  } | null>(null);
  const learnToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const removedDuplicateWordIds = useEditorStore((s) => s.removedDuplicateWordIds);
  const removedDuplicateIdSet = useMemo(
    () => new Set(removedDuplicateWordIds),
    [removedDuplicateWordIds]
  );

  const cuts = useCutRanges();
  const cutOutIds = useMemo(() => {
    const ids = new Set<number>();
    for (const w of words) {
      if (isWordCutOut(w, cuts)) ids.add(w.id);
    }
    return ids;
  }, [words, cuts]);

  const silenceBeforeWordId = useMemo(
    () => silenceCutsBeforeWords(words, cuts, duration),
    [words, cuts, duration]
  );
  const lastWordId = words[words.length - 1]?.id;

  // Splits get a joinable edit boundary in the transcript, like the timeline's
  // marker. Splits at the edge of a skipped region are inert and hidden in both.
  const splitBeforeWordId = useMemo(
    () =>
      mapSplitsToWords(
        words,
        getActiveSceneBoundaries(sceneBoundaries, getKeepRanges(cuts, duration))
      ),
    [sceneBoundaries, cuts, duration, words]
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [correcting, setCorrecting] = useState<{ ids: number[] } | null>(null);
  const [correctText, setCorrectText] = useState("");
  const [assigningSpeaker, setAssigningSpeaker] = useState<{
    ids: number[];
  } | null>(null);
  const [regenerating, setRegenerating] = useState<{ ids: number[] } | null>(null);
  const regenerations = useEditorStore((s) => s.regenerations);
  const revertRegeneration = useEditorStore((s) => s.revertRegeneration);
  // Mirrors Correct / Speaker pickers so selection handlers freeze highlights.
  const freezeSelectionRef = useRef(false);
  // Correct opened from the screen-reader textarea hands focus back on close.
  const correctReturnFocusRef = useRef<HTMLElement | null>(null);

  const {
    selection,
    clearSelection,
    clearMarks,
    handleWordClick,
    releaseToolbar,
  } = useTranscriptSelection({
    containerRef,
    scrollRef,
    cutOutIds,
    freezeSelectionRef,
  });

  const {
    showFollowControl,
    followDirection,
    resumeFollowPlayhead,
    markUserScrollGesture,
  } = useTranscriptPlayheadFollow({
    scrollRef,
    containerRef,
    playing,
    activeWordId,
  });

  // Clicking a word seeks — resume following so playback stays in view.
  const toggleWordScript = useEditorStore((s) => s.toggleWordScript);
  const onWordClick = useCallback(
    (word: Word, el: HTMLElement, altKey: boolean) => {
      if (altKey) {
        // Alt+click: switch this word between Devanagari and English script,
        // or every selected word when it is part of a selection.
        // A native selection (drag, or Select All) wins: take every word span
        // it touches. Otherwise the store's selection, otherwise this word.
        let ids = [word.id];
        const sel = window.getSelection();
        const container = containerRef.current;
        if (sel && !sel.isCollapsed && container && sel.containsNode(el, true)) {
          ids = Array.from(container.querySelectorAll<HTMLElement>("[data-wid]"))
            .filter((n) => sel.containsNode(n, true))
            .map((n) => Number(n.dataset.wid));
        } else {
          const selected = useEditorStore.getState().selectedWordIds;
          if (selected.length > 1 && selected.includes(word.id)) ids = selected;
        }
        toggleWordScript(ids, word.id);
        return;
      }
      resumeFollowPlayhead();
      handleWordClick(word, el);
    },
    [handleWordClick, resumeFollowPlayhead, toggleWordScript, containerRef]
  );

  const toolbarOpen = !!(selection && !correcting && !assigningSpeaker && !regenerating);
  const { setFloating: setToolbarFloating, floatingStyles: toolbarStyles } =
    useWordAnchorFloating({
      open: toolbarOpen,
      wordIds: selection?.ids,
      containerRef,
      placement: "top",
      offsetMain: 8,
    });

  const { setFloating: setCorrectFloating, floatingStyles: correctStyles } =
    useWordAnchorFloating({
      open: !!correcting,
      wordIds: correcting?.ids,
      containerRef,
      placement: "top",
      offsetMain: 12,
    });

  const turns = useMemo(() => groupWordsBySpeaker(words), [words]);

  const deletedCount = useMemo(() => cutOutIds.size, [cutOutIds]);
  const handleImportTranscript = useCallback(
    async (files: FileList | null) => {
      const file = files?.[0];
      if (!file) return;
      if (!isTranscriptFile(file)) {
        alert(t("transcript.invalidFile"));
        return;
      }
      if (
        words.length > 0 &&
        !confirm(t("transcript.replaceConfirm"))
      ) {
        return;
      }
      try {
        const imported = await parseTranscriptFile(file);
        importWords(imported.words, imported.speakers);
      } catch (err) {
        console.error(err);
        alert(
          err instanceof Error
            ? localizeRuntimeMessage(err.message, t)
            : t("error.readTranscript")
        );
      }
    },
    [words.length, importWords, t]
  );

  const cutSelection = useCallback(() => {
    if (!selection) return;
    deleteWords(selection.ids);
    clearSelection();
  }, [selection, deleteWords, clearSelection]);

  const restoreSelection = useCallback(() => {
    if (!selection) return;
    restoreWords(selection.ids);
    clearSelection();
  }, [selection, restoreWords, clearSelection]);

  const selectionDetails = useMemo(() => {
    if (!selection) return null;
    const idSet = new Set(selection.ids);
    const selectedWords = words.filter((w) => idSet.has(w.id));
    if (selectedWords.length === 0) return null;
    const hasPlaceholder = selectedWords.some((w) => isDisfluencyPlaceholder(w.text));
    const allConfirmed = selectedWords.every((w) => confirmedByWordId.has(w.id));
    const overlappingPossibleIds: string[] = [];
    for (const w of selectedWords) {
      const p = possibleByWordId.get(w.id);
      if (p && !overlappingPossibleIds.includes(p.id)) {
        overlappingPossibleIds.push(p.id);
      }
    }
    return {
      expression: selectedWords.map((w) => w.text).join(" "),
      canLearn: !hasPlaceholder && !allConfirmed,
      overlappingPossibleIds,
    };
  }, [selection, words, confirmedByWordId, possibleByWordId]);

  const currentSelectionKey = selection ? selection.ids.join(",") : null;
  const askFillerLang =
    askLangSelectionKey !== null && askLangSelectionKey === currentSelectionKey;

  const applyCustomFiller = useCallback(
    (explicitLang?: CustomFillerLanguage) => {
      if (!selectionDetails || !selectionDetails.canLearn) return;
      const autoLang =
        explicitLang ?? customFillerLanguageForTranscript(transcriptLanguage);
      if (!autoLang) {
        setAskLangSelectionKey(currentSelectionKey);
        return;
      }
      const { entry, created } = addTranscriptCustomFiller({
        expression: selectionDetails.expression,
        language: autoLang,
      });
      if (learnToastTimerRef.current) clearTimeout(learnToastTimerRef.current);
      setLearnToast({
        text: created
          ? `Added "${entry.expression}" to ${formatCustomFillerLanguageLabel(entry.language)} fillers.`
          : `"${entry.expression}" is already in ${formatCustomFillerLanguageLabel(entry.language)} fillers.`,
        undoable: created,
      });
      learnToastTimerRef.current = setTimeout(() => {
        setLearnToast(null);
        learnToastTimerRef.current = null;
      }, 4000);
      setAskLangSelectionKey(null);
      clearSelection();
    },
    [
      selectionDetails,
      transcriptLanguage,
      currentSelectionKey,
      addTranscriptCustomFiller,
      clearSelection,
    ]
  );

  const handleTeachSelection = useCallback(() => {
    applyCustomFiller();
  }, [applyCustomFiller]);

  useEffect(() => {
    return () => {
      if (learnToastTimerRef.current) clearTimeout(learnToastTimerRef.current);
    };
  }, []);

  const handleDismissPossibleSelection = useCallback(() => {
    if (!selectionDetails || selectionDetails.overlappingPossibleIds.length === 0) {
      return;
    }
    dismissReviewCandidates(selectionDetails.overlappingPossibleIds);
    clearSelection();
  }, [selectionDetails, dismissReviewCandidates, clearSelection]);

  const openCorrect = useCallback(
    (ids: number[]) => {
      const idSet = new Set(ids);
      const text = words
        .filter((w) => idSet.has(w.id))
        .map((w) => w.text)
        .join(" ");
      freezeSelectionRef.current = true;
      setCorrectText(text);
      setCorrecting({ ids });
      releaseToolbar();
    },
    [words, releaseToolbar]
  );

  const openCorrectFromText = useCallback(
    (ids: number[], returnFocus: HTMLElement) => {
      correctReturnFocusRef.current = returnFocus;
      openCorrect(ids);
    },
    [openCorrect]
  );

  const closeCorrect = useCallback(() => {
    freezeSelectionRef.current = false;
    clearMarks();
    setCorrecting(null);
    correctReturnFocusRef.current?.focus();
    correctReturnFocusRef.current = null;
  }, [clearMarks]);

  const openSpeakerAssign = useCallback(() => {
    if (!selection) return;
    freezeSelectionRef.current = true;
    setAssigningSpeaker({ ids: selection.ids });
    releaseToolbar();
  }, [selection, releaseToolbar]);

  // Regenerate Speech (Beta): only for languages the voice engine speaks.
  const canRegenerate = voiceLanguageFor(transcriptLanguage) !== null;
  const openRegenerate = useCallback(() => {
    if (!selection) return;
    freezeSelectionRef.current = true;
    setRegenerating({ ids: selection.ids });
    releaseToolbar();
  }, [selection, releaseToolbar]);
  const closeRegenerate = useCallback(() => {
    freezeSelectionRef.current = false;
    clearMarks();
    setRegenerating(null);
    clearSelection();
  }, [clearMarks, clearSelection]);
  /** Regenerated lines the selection touches ("Restore original" puts them back). */
  const selectedRegenIds = useMemo(() => {
    if (!selection || regenerations.length === 0) return [];
    const ids = new Set(selection.ids);
    const out = new Set<string>();
    for (const w of words) if (ids.has(w.id) && w.regenId) out.add(w.regenId);
    return [...out];
  }, [selection, regenerations, words]);
  const restoreRegenerated = useCallback(() => {
    for (const id of selectedRegenIds) revertRegeneration(id);
    clearSelection();
  }, [selectedRegenIds, revertRegeneration, clearSelection]);

  const closeSpeakerAssign = useCallback(() => {
    freezeSelectionRef.current = false;
    clearMarks();
    setAssigningSpeaker(null);
    clearSelection();
  }, [clearMarks, clearSelection]);

  const applyCorrection = useCallback(() => {
    if (!correcting) return;
    correctWords(correcting.ids, correctText);
    closeCorrect();
  }, [correcting, correctText, correctWords, closeCorrect]);

  // Close the correction popover when clicking outside of it.
  const popoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!correcting) return;
    const handler = (e: MouseEvent) => {
      if (!popoverRef.current?.contains(e.target as Node)) closeCorrect();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [correcting, closeCorrect]);

  // Escape clears the transcript selection chrome. Delete / Backspace are handled
  // globally in Editor (cut words restore; kept words / clips delete).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (isTypingTarget(e.target)) return;
      if (selectedWordIds.length === 0) return;
      e.preventDefault();
      clearSelection();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [selectedWordIds, clearSelection]);

  // "@" opens the speaker picker for the current selection.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "@" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (!selection || assigningSpeaker || correcting) return;
      e.preventDefault();
      openSpeakerAssign();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [selection, assigningSpeaker, correcting, openSpeakerAssign]);

  const busy = status === "preparing" || status === "transcribing";
  const targetProgress = progress.value ?? 0.08;

  useEffect(() => {
    if (!busy) return;
    const justStarted = !prevBusyRef.current;
    prevBusyRef.current = true;
    let initialized = !justStarted;
    const timer = window.setInterval(() => {
      setDisplayProgress((cur) => {
        if (!initialized) {
          initialized = true;
          return Math.max(0.02, Math.min(0.99, targetProgress));
        }
        return nextInterpolatedProgress(cur, targetProgress);
      });
    }, 120);
    return () => window.clearInterval(timer);
  }, [busy, targetProgress]);

  useEffect(() => {
    if (busy) return;
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = false;
    if (wasBusy && status === "ready" && words.length > 0) {
      const showTimer = window.setTimeout(() => {
        setDisplayProgress(1);
        setShowSuccessBanner(true);
      }, 0);
      const hideTimer = window.setTimeout(() => {
        setShowSuccessBanner(false);
      }, 2500);
      return () => {
        window.clearTimeout(showTimer);
        window.clearTimeout(hideTimer);
      };
    }
    const resetTimer = window.setTimeout(() => {
      setDisplayProgress(0);
      setShowSuccessBanner(false);
    }, 0);
    return () => window.clearTimeout(resetTimer);
  }, [busy, status, words.length]);

  const displayPercent = formatTranscriptionPercent(
    Math.max(displayProgress, Math.min(0.99, targetProgress)),
    false
  );
  const busyTitle =
    mediaKind === "audio" ? USER_TRANSCRIBING_AUDIO : USER_TRANSCRIBING_VIDEO;

  return (
    // min-h-0 keeps this pane from growing to the transcript's full height —
    // without it the panel wrapper scrolls instead of the list below.
    <section data-tour="transcript" className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-neutral-200/80 bg-white shadow-sm shadow-neutral-950/[0.03] dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none">
      {/* Floats above the scroller rather than sticking inside it, so the
          rubber-band overscroll only carries the transcript, not the bar. */}
      <div data-tour="transcript-header" className="absolute inset-x-0 top-0 z-10 flex h-10 items-center gap-2 border-b border-neutral-100/80 bg-white/75 px-3 backdrop-blur-md sm:px-4 dark:border-neutral-800/80 dark:bg-neutral-900/75">
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">
          {t("transcript.header")}
        </span>
        {/* Colour key for the strike-throughs below; only once there is text. */}
        {status === "ready" && words.length > 0 && (
          <div
            aria-hidden="true"
            className="ml-2 hidden items-center gap-3 whitespace-nowrap text-[11px] text-neutral-500 @3xl:flex dark:text-neutral-400"
          >
            <span className="flex items-center gap-1.5">
              <span className="h-[3px] w-3 rounded-full bg-[#E5484D] dark:bg-[#EC5D5E]" />
              {t("legend.fillerSilence")}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-[3px] w-3 rounded-full bg-[#6E56CF] dark:bg-[#8E7CFF]" />
              {t("legend.duplicate")}
            </span>
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {deletedCount > 0 && (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-[#E5484D]/10 px-2 py-0.5 text-[10px] font-medium text-[#CE2C31] line-through decoration-[#E5484D] dark:bg-[#E5484D]/20 dark:text-[#FF9592]">
              {t(
                deletedCount === 1
                  ? "transcript.wordDeleted"
                  : "transcript.wordsDeleted",
                { count: deletedCount }
              )}
            </span>
          )}
          {status === "ready" && (
            <button
              type="button"
              data-testid="duplicates-panel-toggle"
              data-tour="duplicates"
              onClick={() =>
                setActiveToolPanel(
                  activeToolPanel === "duplicates" ? null : "duplicates"
                )
              }
              title="Review duplicate takes"
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition ${
                activeToolPanel === "duplicates"
                  ? "bg-[#6E56CF]/12 text-[#5746AF] dark:bg-[#6E56CF]/25 dark:text-[#BAA7FF]"
                  : activeDuplicateCount > 0
                    ? "text-[#5746AF] hover:bg-[#6E56CF]/10 dark:text-[#BAA7FF] dark:hover:bg-[#6E56CF]/20"
                    : "text-neutral-500 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              }`}
            >
              <Layers size={13} />
              <span className="hidden @lg:inline">Duplicates</span>
              {/* Wrapped: the badge sets its own display, so hide the wrapper. */}
              <span className="hidden @xl:inline-flex">
                <BetaBadge />
              </span>
              {activeDuplicateCount > 0 && (
                <span className="rounded-full bg-[#6E56CF] px-1.5 text-[10px] font-semibold tabular-nums text-white dark:bg-[#8E7CFF] dark:text-neutral-950">
                  {activeDuplicateCount}
                </span>
              )}
            </button>
          )}
          {busy && (
            // Greyed stand-ins while the transcript is made, so people (and the
            // first-run tour) can see what unlocks once it is ready.
            <>
              <button
                type="button"
                disabled
                data-tour="duplicates"
                data-testid="duplicates-panel-toggle-pending"
                title="Duplicates unlock when the transcript is ready"
                className="flex h-7 cursor-not-allowed items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-neutral-400 opacity-60 dark:text-neutral-500"
              >
                <Layers size={13} />
                <span className="hidden @lg:inline">Duplicates</span>
                <span className="hidden @xl:inline-flex">
                  <BetaBadge />
                </span>
              </button>
              <button
                type="button"
                disabled
                data-tour="tools"
                data-testid="transcript-tools-trigger-pending"
                title="Tools unlock when the transcript is ready"
                className="flex h-7 cursor-not-allowed items-center gap-1.5 rounded-full px-2.5 text-xs text-neutral-400 opacity-60 dark:text-neutral-500"
              >
                <Zap size={14} />
                <span className="hidden @xl:inline">{t("common.tools")}</span>
              </button>
            </>
          )}
          {status === "ready" && <TranscriptToolsMenu />}
          {(status === "ready" || status === "error" || status === "transcribing") && (
            <>
              <label
                title={t("transcript.replace")}
                className="flex cursor-pointer h-7 items-center gap-1.5 rounded-full px-2.5 text-xs text-neutral-500 transition hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                <ArrowUpFromLine size={14} />
                <span className="hidden @2xl:inline">{t("common.import")}</span>
                <input
                  ref={importInputRef}
                  type="file"
                  accept={TRANSCRIPT_ACCEPT}
                  // Keep in the layout tree — display:none can block the OS picker.
                  className="sr-only"
                  onChange={(e) => {
                    const files = e.target.files;
                    e.target.value = "";
                    void handleImportTranscript(files);
                  }}
                />
              </label>
            </>
          )}
          <button
            onClick={toggleShowDeleted}
            title={showDeleted ? t("transcript.hideDeleted") : t("transcript.showDeleted")}
            className="flex cursor-pointer h-7 items-center gap-1.5 rounded-full px-2.5 text-xs text-neutral-500 transition hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
          >
            {showDeleted ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
        </div>
      </div>

      {status === "ready" && words.length > 0 && (
        <TranscriptTextLayer cutOutIds={cutOutIds} onCorrect={openCorrectFromText} />
      )}

      <div
        ref={scrollRef}
        className="scrollbar-none relative min-h-0 flex-1 overflow-y-auto pt-10 scroll-pt-10"
      >
        <div ref={containerRef} className="relative mx-auto max-w-2xl px-4 py-6 sm:px-8 sm:py-8">
          {busy && (
            <div
              data-testid="transcription-progress-card"
              className="mx-auto mt-10 max-w-sm rounded-2xl border border-neutral-200/90 bg-neutral-50/80 px-5 py-5 dark:border-neutral-800 dark:bg-neutral-900/60"
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
                  {busyTitle}
                </p>
                <span
                  data-testid="transcription-progress-percent"
                  className="text-sm font-medium tabular-nums text-neutral-500 dark:text-neutral-400"
                >
                  {displayPercent}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Transcription progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={displayPercent}
                className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
              >
                <div
                  className="h-full rounded-full bg-neutral-900 transition-[width] duration-200 ease-out dark:bg-neutral-100"
                  style={{ width: `${displayPercent}%` }}
                />
              </div>
            </div>
          )}

          {status === "transcribing" && <LiveTranscriptPreview />}

          {showSuccessBanner && status === "ready" && (
            <div
              role="status"
              data-testid="transcription-complete-banner"
              className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300"
            >
              <span className="flex items-center gap-2">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>{USER_TRANSCRIPTION_COMPLETE}</span>
              </span>
              <span
                data-testid="transcription-complete-percent"
                className="tabular-nums opacity-80"
              >
                {formatTranscriptionPercent(displayProgress, true)}%
              </span>
            </div>
          )}

          {status === "error" && (
            <div
              role="alert"
              data-testid="transcription-error-card"
              className="mx-auto mt-8 max-w-md space-y-3 rounded-2xl border border-neutral-200 bg-neutral-50/90 p-5 dark:border-neutral-800 dark:bg-neutral-900/70"
            >
              <div className="space-y-1">
                <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  {USER_TRANSCRIPTION_FAILED_TITLE}
                </p>
                <p className="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  {USER_TRANSCRIPTION_FAILED_BODY}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {getCachedTranscriptionAudio(videoFile) && (
                  <button
                    type="button"
                    data-testid="transcription-retry-button"
                    onClick={() => {
                      const audio = getCachedTranscriptionAudio(videoFile);
                      if (!audio) return;
                      if (source === "whisperx") {
                        void transcribeWithWhisperX(audio);
                      } else {
                        const copy = new Float32Array(audio);
                        transcribe(copy, copy.length / VAD_SAMPLE_RATE);
                      }
                    }}
                    className="cursor-pointer rounded-full bg-neutral-950 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                  >
                    {t("common.retry")}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="transcription-diagnostics-button"
                  onClick={() => setRuntimeDialogOpen(true)}
                  className="cursor-pointer rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                >
                  Diagnostics
                </button>
              </div>
            </div>
          )}

          {runtimeDialogOpen && (
            <TranscriptionRuntimeDialog
              failureReport={lastTranscriptionFailure}
              onClose={() => setRuntimeDialogOpen(false)}
            />
          )}

          {status === "ready" && words.length === 0 && (
              <p className="mt-2 flex items-center gap-1 text-sm font-medium text-neutral-500 dark:text-neutral-500">
                <VolumeOff size={16} /> {t("transcript.noSpeech")}
              </p>
          )}

          {status === "ready" && (
            <div className="transcript-words selection:bg-transparent">
              {turns.map((turn) => {
                const visible = showDeleted
                  ? turn.words
                  : turn.words.filter((w) => !cutOutIds.has(w.id));
                if (visible.length === 0) return null;
                // First turn in the full word list has no previous speaker to borrow from.
                const canMove = turn.words[0].id !== words[0]?.id;
                return (
                  <div key={`${turn.speaker}-${turn.words[0].id}`} className="mb-7">
                    <SpeakerLabel
                      speakerId={turn.speaker}
                      turnWordIds={turn.words.map((w) => w.id)}
                      turnStartWordId={turn.words[0].id}
                      canMove={canMove}
                    />
                    <p className="select-text text-[15px] leading-8">
                      {visible.map((w) => {
                        const split = splitBeforeWordId.get(w.id);
                        const confirmedCand = confirmedByWordId.get(w.id);
                        const possibleCand = possibleByWordId.get(w.id);
                        return (
                          <React.Fragment key={w.id}>
                            {showDeleted && silenceBeforeWordId.has(w.id) && (
                              <SilenceMarker seconds={silenceBeforeWordId.get(w.id)!} />
                            )}
                            {split && (
                              <SplitMarker
                                boundaryId={split.id}
                                onJoin={removeSceneBoundary}
                              />
                            )}
                            <WordSpan
                              word={w}
                              duplicatePending={duplicatePendingById.get(w.id) ?? null}
                              duplicateCut={removedDuplicateIdSet.has(w.id)}
                              cutOut={cutOutIds.has(w.id)}
                              active={w.id === activeWordId}
                              fillerCategory={
                                confirmedCand
                                  ? "confirmed"
                                  : possibleCand
                                    ? "possible"
                                    : null
                              }
                              fillerReason={
                                confirmedCand?.reason ?? possibleCand?.reason
                              }
                              onClick={onWordClick}
                            />
                            {showDeleted && w.id === lastWordId && silenceBeforeWordId.has(-1) && (
                              <SilenceMarker seconds={silenceBeforeWordId.get(-1)!} />
                            )}
                          </React.Fragment>
                        );
                      })}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {toolbarOpen && selection && (
            <FloatingPortal>
              <div
                ref={setToolbarFloating}
                data-transcript-toolbar
                className="z-40 flex items-center gap-0.5 rounded-full border border-neutral-200/80 bg-white/95 p-1 shadow-xl shadow-neutral-950/10 backdrop-blur-xl dark:border-neutral-700 dark:bg-neutral-800/95 dark:shadow-black/40"
                style={toolbarStyles}
                onMouseDown={(e) => e.preventDefault()}
              >
                {selection.anyKept && (
                  <button
                    onClick={cutSelection}
                    className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-neutral-700 transition hover:bg-red-50 hover:text-red-600 dark:text-neutral-200 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                  >
                    <Scissors size={13} />
                    {t("transcript.cut")}
                  </button>
                )}
                {selection.anyDeleted && (
                  <button
                    onClick={restoreSelection}
                    className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-neutral-700 transition hover:bg-emerald-50 hover:text-emerald-600 dark:text-neutral-200 dark:hover:bg-emerald-950/40 dark:hover:text-emerald-400"
                  >
                    <RotateCcw size={13} />
                    {t("common.restore")}
                  </button>
                )}
                <button
                  onClick={() => openCorrect(selection.ids)}
                  className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-neutral-700 transition hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                >
                  <Pencil size={13} />
                  {t("transcript.correct")}
                </button>
                {canRegenerate && selection.anyKept && !selection.anyDeleted && (
                  <button
                    onClick={openRegenerate}
                    data-action="regenerate-speech"
                    className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-neutral-700 transition hover:bg-violet-50 hover:text-[#5746AF] dark:text-neutral-200 dark:hover:bg-violet-950/40 dark:hover:text-[#BAA7FF]"
                  >
                    <AudioLines size={13} />
                    {t("regen.action")}
                    <BetaBadge />
                  </button>
                )}
                {selectedRegenIds.length > 0 && (
                  <button
                    onClick={restoreRegenerated}
                    data-action="restore-original-speech"
                    className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-neutral-700 transition hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-700"
                  >
                    <RotateCcw size={13} />
                    {t("regen.restore")}
                  </button>
                )}
                <SelectionSpeakerButton onClick={openSpeakerAssign} />
                {selectionDetails?.canLearn && (
                  <div className="flex items-center gap-1 border-l border-neutral-200 pl-1 dark:border-neutral-700">
                    {askFillerLang ? (
                      <div className="flex items-center gap-1 px-1">
                        <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          Language:
                        </span>
                        {(
                          [
                            ["hinglish", "Hinglish"],
                            ["hi", "Hindi"],
                            ["mr", "Marathi"],
                            ["en", "English"],
                            ["ur", "Urdu"],
                          ] as Array<[CustomFillerLanguage, string]>
                        ).map(([langId, label]) => (
                          <button
                            key={langId}
                            type="button"
                            onClick={() => applyCustomFiller(langId)}
                            className="cursor-pointer rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <button
                        type="button"
                        data-action="add-to-custom-fillers"
                        onClick={handleTeachSelection}
                        className="flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-rose-600 transition hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Sparkles size={13} />
                        <span>Add to Custom Fillers</span>
                      </button>
                    )}
                  </div>
                )}
                {selectionDetails &&
                  selectionDetails.overlappingPossibleIds.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDismissPossibleSelection}
                      className="cursor-pointer rounded-full px-2.5 py-1.5 text-[12px] font-medium text-neutral-500 transition hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-700"
                      title="Keep / mark as meaningful speech"
                    >
                      Not filler
                    </button>
                  )}
              </div>
            </FloatingPortal>
          )}

          {learnToast && (
            <FloatingPortal>
              <div
                role="status"
                aria-live="polite"
                className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-rose-200 bg-neutral-900 px-4 py-2 text-xs font-medium text-white shadow-lg dark:border-rose-900 dark:bg-neutral-100 dark:text-neutral-900"
              >
                <span>{learnToast.text}</span>
                {learnToast.undoable && (
                  <button
                    type="button"
                    onClick={() => {
                      undo();
                      setLearnToast(null);
                    }}
                    className="cursor-pointer font-semibold text-amber-300 underline underline-offset-2 hover:text-amber-200 dark:text-rose-600"
                  >
                    Undo
                  </button>
                )}
              </div>
            </FloatingPortal>
          )}

          {regenerating && (
            <RegenerateSpeechPopover
              wordIds={regenerating.ids}
              containerRef={containerRef}
              onClose={closeRegenerate}
            />
          )}

          {assigningSpeaker && (
            <SelectionSpeakerPopover
              wordIds={assigningSpeaker.ids}
              containerRef={containerRef}
              onClose={closeSpeakerAssign}
            />
          )}

          {correcting && (
            <FloatingPortal>
              <div
                ref={(node: HTMLDivElement | null) => {
                  popoverRef.current = node;
                  setCorrectFloating(node);
                }}
                className="z-40 w-80 max-w-[calc(100vw-16px)] rounded-2xl border border-neutral-200/80 bg-white p-3.5 shadow-xl shadow-neutral-950/10 dark:border-neutral-700 dark:bg-neutral-800 dark:shadow-black/40"
                style={correctStyles}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-neutral-800 dark:text-neutral-100">{t("transcript.correct")}</span>
                  <button
                    onClick={closeCorrect}
                    aria-label="Close"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
                  >
                    <X size={13} />
                  </button>
                </div>
                <input
                  autoFocus
                  value={correctText}
                  onChange={(e) => setCorrectText(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applyCorrection();
                    else if (e.key === "Escape") closeCorrect();
                  }}
                  className="w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm text-neutral-800 outline-none focus:border-neutral-500 focus:bg-white dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:border-neutral-400 dark:focus:bg-neutral-950"
                />
                <div className="mt-2.5 flex justify-end">
                  <button
                    onClick={applyCorrection}
                    disabled={correctText.trim().length === 0}
                    className="cursor-pointer flex h-8 items-center rounded-full bg-neutral-950 px-4 text-[13px] font-medium text-white transition hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                  >
                    {t("transcript.correct")}
                  </button>
                </div>
              </div>
            </FloatingPortal>
          )}
        </div>
      </div>
      {/* Gradient overlay — must match the transcript panel surface */}
      <div className="absolute z-10 pointer-events-none inset-x-0 bottom-0 w-full h-20 bg-gradient-to-t from-white to-transparent dark:from-neutral-900" />
      {showFollowControl && (
        <button
          type="button"
          onClick={resumeFollowPlayhead}
          title={t("transcript.scrollWithPlayhead")}
          className="absolute bottom-5 left-1/2 z-20 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-neutral-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-neutral-700 backdrop-blur-sm transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-800/95 dark:text-neutral-200 dark:hover:bg-neutral-700"
        >
          {followDirection === "up" && <ArrowUp size={13} />}
          {followDirection === "down" && <ArrowDown size={13} />}
          {followDirection === null && <ChevronLast size={13} />}
          {t("transcript.follow")}
        </button>
      )}
      <TranscriptScrollIndicator
        scrollRef={scrollRef}
        contentRef={containerRef}
        onUserScroll={markUserScrollGesture}
      />
    </section>
  );
}
