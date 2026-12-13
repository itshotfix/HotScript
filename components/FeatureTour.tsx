"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useFloating,
} from "@floating-ui/react";
import { useEditorStore } from "@/lib/store";
import { voiceLanguageFor } from "@/lib/regenerate";
import { findTourAnchor, hasSeenTour, tourStepsFor, useTourStore } from "@/lib/tour";

/** Lets the editor layout settle after upload before the first spotlight. */
const START_DELAY_MS = 700;
/** Breathing room between the spotlighted element and the dimmed area. */
const SPOTLIGHT_PAD = 6;

type Rect = { top: number; left: number; width: number; height: number };

function sameRect(a: Rect | null, b: Rect | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height)
  );
}

/**
 * Starts the tour once per browser / install: when a newly uploaded file opens
 * (not a reopened project), while its transcript is being made. Closes it
 * without marking it seen if the project closes or transcription fails.
 */
export function useFirstRunTour() {
  const videoFile = useEditorStore((s) => s.videoFile);
  const status = useEditorStore((s) => s.status);
  const start = useTourStore((s) => s.start);
  const dismiss = useTourStore((s) => s.dismiss);

  useEffect(() => {
    // Any file change (new upload, reopened project, start over) ends a tour
    // that belonged to the previous one.
    dismiss();
    if (!videoFile) return;
    // openProject sets an id; a fresh upload or transcript import does not.
    if (useEditorStore.getState().projectId !== null) return;
    if (hasSeenTour()) return;
    const timer = window.setTimeout(() => {
      const s = useEditorStore.getState();
      if (s.videoFile !== videoFile) return;
      if (s.status === "idle" || s.status === "error") return;
      start();
    }, START_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [videoFile, start, dismiss]);

  useEffect(() => {
    if (status === "error" || status === "idle") dismiss();
  }, [status, dismiss]);
}

export default function FeatureTour() {
  const open = useTourStore((s) => s.open);
  return open ? <TourOverlay /> : null;
}

function TourOverlay() {
  const complete = useTourStore((s) => s.complete);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const steps = useMemo(
    () => tourStepsFor({ canRegenerate: voiceLanguageFor(transcriptLanguage) !== null }),
    [transcriptLanguage]
  );
  const [index, setIndex] = useState(0);
  const step = steps[Math.min(index, steps.length - 1)];
  const last = index >= steps.length - 1;

  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const bodyId = useId();

  const { refs, floatingStyles } = useFloating({
    open: true,
    placement: "bottom",
    strategy: "fixed",
    middleware: [offset(SPOTLIGHT_PAD + 10), flip({ padding: 12 }), shift({ padding: 12 })],
    whileElementsMounted: autoUpdate,
  });

  // Track the anchor every frame: elements appear, move and re-render while
  // the transcript loads (greyed buttons turn live, the panel fills in).
  useLayoutEffect(() => {
    let raf = 0;
    let current: HTMLElement | null = null;
    let currentRect: Rect | null = null;
    const tick = () => {
      const el = findTourAnchor(step);
      if (el !== current) {
        current = el;
        setAnchor(el);
        refs.setReference(el);
      }
      let next: Rect | null = null;
      if (el) {
        const r = el.getBoundingClientRect();
        next = { top: r.top, left: r.left, width: r.width, height: r.height };
      }
      if (!sameRect(next, currentRect)) {
        currentRect = next;
        setRect(next);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [step, refs]);

  const goNext = useCallback(() => {
    if (last) complete();
    else setIndex((i) => i + 1);
  }, [last, complete]);
  const goBack = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [index]);

  // Window capture runs before the editor's document-level shortcuts, so no
  // key reaches them (Space would play, Delete would cut words behind us).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.type !== "keydown") return;
      if (e.key === "Escape") {
        e.preventDefault();
        complete();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      } else if (e.key === "Tab") {
        // Keep focus inside the card.
        const card = cardRef.current;
        if (!card) return;
        const items = Array.from(card.querySelectorAll<HTMLElement>("button:not([disabled])"));
        if (items.length === 0) return;
        const pos = items.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        const nextPos = e.shiftKey
          ? (pos <= 0 ? items.length : pos) - 1
          : (pos + 1) % items.length;
        items[nextPos].focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
  }, [complete, goNext, goBack]);

  if (!step) return null;

  const spotlight = rect && anchor
    ? {
        top: rect.top - SPOTLIGHT_PAD,
        left: rect.left - SPOTLIGHT_PAD,
        width: rect.width + SPOTLIGHT_PAD * 2,
        height: rect.height + SPOTLIGHT_PAD * 2,
      }
    : null;

  return (
    <FloatingPortal>
      <div data-testid="feature-tour" className="fixed inset-0 z-[70]">
        {/* Swallows clicks on the app behind the tour. */}
        <div
          aria-hidden="true"
          className={`absolute inset-0 ${spotlight ? "" : "bg-neutral-950/45"}`}
        />
        {spotlight && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed rounded-2xl ring-2 ring-white/90 transition-all duration-200 ease-out motion-reduce:transition-none dark:ring-neutral-200/70"
            style={{ ...spotlight, boxShadow: "0 0 0 9999px rgb(10 10 10 / 0.45)" }}
          />
        )}
        <div
          ref={(el) => {
            cardRef.current = el;
            refs.setFloating(el);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          data-testid="feature-tour-card"
          style={
            spotlight
              ? floatingStyles
              : { position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)" }
          }
          className="w-[min(20rem,calc(100vw-24px))] rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-xl shadow-neutral-950/[0.12] dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-black/50"
        >
          <p
            aria-live="polite"
            className="text-[11px] font-medium tabular-nums tracking-wide text-neutral-500 dark:text-neutral-400"
          >
            {index + 1} / {steps.length}
          </p>
          <h2
            id={titleId}
            className="mt-1.5 text-[15px] font-semibold tracking-[-0.01em] text-neutral-950 dark:text-neutral-50"
          >
            {step.title}
          </h2>
          <p
            id={bodyId}
            className="mt-1 text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-300"
          >
            {step.body}
          </p>
          <div className="mt-4 flex items-center gap-2">
            {!last && (
              <button
                type="button"
                data-testid="feature-tour-skip"
                onClick={complete}
                className="cursor-pointer text-[12px] text-neutral-500 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
              >
                Skip tour
              </button>
            )}
            <div className="ml-auto flex items-center gap-2">
              {index > 0 && (
                <button
                  type="button"
                  data-testid="feature-tour-back"
                  onClick={goBack}
                  className="h-8 cursor-pointer rounded-full border border-neutral-200 px-3.5 text-[12.5px] font-medium text-neutral-700 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
                >
                  Back
                </button>
              )}
              <button
                ref={nextRef}
                type="button"
                data-testid="feature-tour-next"
                onClick={goNext}
                className="h-8 cursor-pointer rounded-full bg-neutral-950 px-4 text-[12.5px] font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-50 dark:text-neutral-950 dark:hover:bg-neutral-200"
              >
                {last ? "Finish" : "Next"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </FloatingPortal>
  );
}
