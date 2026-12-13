"use client";

/**
 * Regenerate Speech (Beta) popover: type a new line for the selected words and
 * replace their audio with the same speaker's cloned voice, generated locally.
 * Opened from the transcript selection toolbar; only offered for transcript
 * languages the voice engine speaks (lib/regenerate.ts VOICE_LANGUAGE_FOR).
 *
 * Styling copies the Correct popover so it fits in until it gets its own look.
 */
import { FloatingPortal } from "@floating-ui/react";
import { Loader2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import BetaBadge from "./BetaBadge";
import { useI18n } from "./I18nProvider";
import { useWordAnchorFloating } from "@/hooks/useWordAnchorFloating";
import { getCutRanges } from "@/lib/edits";
import { extractAudioClip } from "@/lib/mediaEngine";
import { isFillerWord } from "@/lib/fillers";
import {
  encodePcm16Wav,
  estimateSpeechSeconds,
  fitPcmLength,
  MAX_TEXT_CHARS,
  parsePcm16Wav,
  pickReferenceWindow,
  planFit,
  resolveRegenerateTarget,
  speakerCharsPerSecond,
  voiceLanguageFor,
  type SelectionProblem,
} from "@/lib/regenerate";
import { useEditorStore } from "@/lib/store";
import {
  fetchVoiceStatus,
  generateLine,
  installVoiceEngine,
  VoiceClientError,
} from "@/lib/voiceClient";
import type { VoiceStatusInfo } from "@/lib/voice/types";
import type { MessageKey } from "@/lib/i18n/messages/en";

const PROBLEM_KEY: Record<SelectionProblem, MessageKey | null> = {
  empty: null,
  deleted: "regen.problemDeleted",
  "multiple-speakers": "regen.problemSpeakers",
  "crosses-cut": "regen.problemCut",
  "too-long": "regen.problemTooLong",
};

/** Voice references already cut from a media file, by window. */
const referenceCache = new WeakMap<File, Map<string, Uint8Array>>();

async function referenceFor(file: File, start: number, end: number): Promise<Uint8Array> {
  let byWindow = referenceCache.get(file);
  if (!byWindow) {
    byWindow = new Map();
    referenceCache.set(file, byWindow);
  }
  const key = `${start.toFixed(3)}-${end.toFixed(3)}`;
  const hit = byWindow.get(key);
  if (hit) return hit;
  const wav = await extractAudioClip(file, start, end);
  byWindow.set(key, wav);
  return wav;
}

export default function RegenerateSpeechPopover({
  wordIds,
  containerRef,
  onClose,
}: {
  wordIds: number[];
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const words = useEditorStore((s) => s.words);
  const manualCuts = useEditorStore((s) => s.manualCuts);
  const duration = useEditorStore((s) => s.duration);
  const regenerations = useEditorStore((s) => s.regenerations);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const voiceLanguage = voiceLanguageFor(transcriptLanguage);

  const resolved = useMemo(
    () =>
      resolveRegenerateTarget(
        words,
        wordIds,
        getCutRanges(words, duration, manualCuts),
        regenerations,
        duration
      ),
    // Resolve once for the selection that opened the popover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wordIds]
  );
  const target = resolved.ok ? resolved.target : null;

  const [text, setText] = useState(() => target?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    resolved.ok ? null : PROBLEM_KEY[resolved.problem] ? t(PROBLEM_KEY[resolved.problem]!) : null
  );
  const [status, setStatus] = useState<VoiceStatusInfo | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void fetchVoiceStatus().then((s) => {
      if (live) setStatus(s);
    });
    return () => {
      live = false;
      abortRef.current?.abort();
    };
  }, []);

  // While the engine installs (here or from an earlier popover), check every few seconds.
  const installing = status?.installing === true;
  useEffect(() => {
    if (!installing) return;
    let live = true;
    const timer = setInterval(() => {
      void fetchVoiceStatus().then((s) => {
        if (live) setStatus(s);
      });
    }, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [installing]);

  const install = useCallback(async () => {
    setStatus(await installVoiceEngine());
  }, []);

  const { setFloating, floatingStyles } = useWordAnchorFloating({
    open: true,
    wordIds,
    containerRef,
    placement: "top",
    offsetMain: 12,
  });

  // Close on outside click, unless a line is generating.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (busy) return;
      if (!panelRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [busy, onClose]);

  // Fit meter: estimated length of the typed line against the room it has.
  const fit = useMemo(() => {
    if (!target || !text.trim()) return null;
    const cps = speakerCharsPerSecond(words, target.speaker);
    return planFit(
      estimateSpeechSeconds(text, cps),
      target.end - target.start,
      target.maxEnd - target.start
    );
  }, [target, text, words]);

  const generate = useCallback(async () => {
    if (!target || !voiceLanguage || busy) return;
    const line = text.replace(/\s+/g, " ").trim();
    if (!line) return;
    const state = useEditorStore.getState();
    const file = state.videoFile;
    if (!file) return;
    const reference = pickReferenceWindow(
      state.words,
      target.speaker,
      isFillerWord,
      state.regenerations
    );
    if (!reference) {
      setError(t("regen.problemReference"));
      return;
    }
    setBusy(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    const wordsAtStart = state.words;
    try {
      const refWav = await referenceFor(file, reference.start, reference.end);
      const result = await generateLine(refWav, line, voiceLanguage, controller.signal);
      const pcm = parsePcm16Wav(result.wav);
      if (!pcm) throw new VoiceClientError("failed", t("regen.failed"));
      const speech = pcm.samples.length / pcm.sampleRate;
      const plan = planFit(speech, target.end - target.start, target.maxEnd - target.start);
      if (plan.status === "too-long") {
        setError(t("regen.fitTooLong"));
        return;
      }
      const now = useEditorStore.getState();
      if (now.words !== wordsAtStart || now.videoFile !== file) {
        setError(t("regen.changed"));
        return;
      }
      const audio = fitPcmLength(pcm, plan.slot * plan.stretch);
      now.applyRegeneration(
        target,
        {
          id: crypto.randomUUID(),
          start: target.start,
          end: target.start + plan.slot,
          text: line,
          speaker: target.speaker,
          voiceLanguage,
          engine: result.engine,
          audio: new Blob([encodePcm16Wav(audio).buffer as ArrayBuffer], { type: "audio/wav" }),
          stretch: plan.stretch,
          createdAt: Date.now(),
        },
        speech
      );
      onClose();
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error && err.message ? err.message : t("regen.failed"));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }, [target, voiceLanguage, busy, text, t, onClose]);

  const notInstalled = status && !status.ready;
  const canGenerate =
    !!target &&
    !!voiceLanguage &&
    !!text.trim() &&
    !busy &&
    status?.ready === true &&
    fit?.status !== "too-long";

  return (
    <FloatingPortal>
      <div
        ref={(node: HTMLDivElement | null) => {
          panelRef.current = node;
          setFloating(node);
        }}
        data-regenerate-popover
        className="z-40 w-96 max-w-[calc(100vw-16px)] rounded-2xl border border-neutral-200/80 bg-white p-3.5 shadow-xl shadow-neutral-950/10 dark:border-neutral-700 dark:bg-neutral-800 dark:shadow-black/40"
        style={floatingStyles}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[13px] font-semibold text-neutral-800 dark:text-neutral-100">
            {t("regen.title")}
            <BetaBadge />
          </span>
          <button
            onClick={onClose}
            disabled={busy}
            aria-label={t("common.close")}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 disabled:opacity-40 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
          >
            <X size={13} />
          </button>
        </div>

        {target && (
          <textarea
            autoFocus
            rows={2}
            value={text}
            maxLength={MAX_TEXT_CHARS}
            disabled={busy}
            placeholder={t("regen.placeholder")}
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void generate();
              } else if (e.key === "Escape" && !busy) onClose();
            }}
            className="w-full resize-none rounded-xl border border-neutral-300 bg-neutral-50 px-3 py-2 text-sm text-neutral-800 outline-none focus:border-neutral-500 focus:bg-white disabled:opacity-60 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:border-neutral-400 dark:focus:bg-neutral-950"
          />
        )}

        {fit && !error && (
          <p
            data-fit={fit.status}
            className={`mt-1.5 text-[11.5px] ${
              fit.status === "fits"
                ? "text-emerald-700 dark:text-emerald-400"
                : fit.status === "rushed"
                  ? "text-amber-700 dark:text-amber-400"
                  : "text-red-600 dark:text-red-400"
            }`}
          >
            {fit.status === "fits"
              ? t("regen.fitOk")
              : fit.status === "rushed"
                ? t("regen.fitRushed", { ratio: fit.stretch.toFixed(2) })
                : t("regen.fitTooLong")}
          </p>
        )}

        {notInstalled && installing && (
          <p className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-neutral-600 dark:text-neutral-300">
            <Loader2 size={12} className="shrink-0 animate-spin" />
            {t("regen.installing")}
          </p>
        )}

        {notInstalled && !installing && status.canInstall && (
          <div className="mt-1.5 text-[11.5px] text-neutral-600 dark:text-neutral-300">
            {status.installError && (
              <p className="mb-1 text-red-600 dark:text-red-400">
                {t("regen.installFailed")} {status.installError}
              </p>
            )}
            <p>
              {status.reason ?? ""} {t("regen.installNote")}
            </p>
            <button
              onClick={() => void install()}
              className="mt-1.5 flex h-7 cursor-pointer items-center rounded-full border border-neutral-300 px-3 text-[12px] font-medium text-neutral-800 transition hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-100 dark:hover:bg-neutral-700"
            >
              {t("regen.install")}
            </button>
          </div>
        )}

        {notInstalled && !installing && !status.canInstall && (
          <p className="mt-1.5 text-[11.5px] text-neutral-600 dark:text-neutral-300">
            {status.reason ?? ""} {t("regen.notInstalled", { command: status.setupCommand })}
          </p>
        )}

        {error && <p className="mt-1.5 text-[11.5px] text-red-600 dark:text-red-400">{error}</p>}

        {busy && (
          <p className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-neutral-500 dark:text-neutral-400">
            <Loader2 size={12} className="animate-spin" />
            {t("regen.generating")} {t("regen.firstRun")}
          </p>
        )}

        <div className="mt-2.5 flex items-center justify-between gap-3">
          <span className="text-[10.5px] leading-snug text-neutral-400 dark:text-neutral-500">
            {t("regen.consent")}
          </span>
          <button
            onClick={() => void generate()}
            disabled={!canGenerate}
            className="flex h-8 shrink-0 cursor-pointer items-center rounded-full bg-neutral-950 px-4 text-[13px] font-medium text-white transition hover:bg-neutral-800 disabled:cursor-default disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            {t("regen.generate")}
          </button>
        </div>
      </div>
    </FloatingPortal>
  );
}
