"use client";

import { useEffect } from "react";
import { FloatingPortal } from "@floating-ui/react";
import { BookOpen, X } from "lucide-react";
import FillerDictionaryView from "./FillerDictionaryView";

interface FillerDictionaryDialogProps {
  onClose: () => void;
}

/**
 * Portal-rendered standalone Filler Dictionary dialog (kept accessible if triggered
 * outside the docked editor drawer; uses FloatingPortal so CSS backdrop-blur headers
 * never clip fixed positioning).
 */
export default function FillerDictionaryDialog({
  onClose,
}: FillerDictionaryDialogProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <FloatingPortal>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="filler-dict-title"
        className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-sm dark:bg-black/60"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-neutral-200/80 bg-white shadow-2xl shadow-neutral-950/15 dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-black/50">
          <div className="flex items-start justify-between border-b border-neutral-100 px-5 py-4 dark:border-neutral-800">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-neutral-500 dark:text-neutral-400">
                <BookOpen size={14} />
                <span>Personal Filler Database (Local Only)</span>
              </div>
              <h2
                id="filler-dict-title"
                className="mt-1 text-base font-semibold text-neutral-900 dark:text-neutral-100"
              >
                Filler Dictionary &amp; Lexicon
              </h2>
              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                Manage personal filler rules separately from the read-only built-in lexicon.
              </p>
            </div>
            <button
              type="button"
              aria-label="Close filler dictionary"
              onClick={onClose}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <X size={15} />
            </button>
          </div>
          <FillerDictionaryView />
        </div>
      </div>
    </FloatingPortal>
  );
}
