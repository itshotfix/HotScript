"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import {
  INDIAN_TRANSCRIPT_LANGUAGE_ORDER,
  INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER,
  TRANSCRIPT_LANGUAGES,
  type TranscriptLanguage,
} from "@/lib/languages";
import type { MediaKind } from "@/lib/media";
import type { TranscriptSource } from "@/lib/source";
import BetaBadge from "./BetaBadge";
import LanguageGlyph from "./LanguageGlyph";
import { useI18n } from "./I18nProvider";

interface ImportLanguageDialogProps {
  file: File;
  mediaKind?: MediaKind;
  source?: TranscriptSource;
  initialLanguage: TranscriptLanguage;
  onCancel: () => void;
  onConfirm: (language: TranscriptLanguage) => void;
}

/** Full cards for the long-standing languages; the Beta ones sit as chips below. */
const MAIN_INDIAN = INDIAN_TRANSCRIPT_LANGUAGE_ORDER.filter(
  (id) => !TRANSCRIPT_LANGUAGES[id].beta,
);
const BETA_INDIAN = INDIAN_TRANSCRIPT_LANGUAGE_ORDER.filter(
  (id) => TRANSCRIPT_LANGUAGES[id].beta,
);
/** Reading order of every option: main cards, Beta chips, international chips. */
const OPTION_ORDER: TranscriptLanguage[] = [
  ...MAIN_INDIAN,
  ...BETA_INDIAN,
  ...INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER,
  "auto",
];

const COMPACT_DESCRIPTIONS: Partial<Record<TranscriptLanguage, string>> = {
  hinglish: "Hindi + English",
  hi: "Devanagari",
  mr: "Devanagari",
  en: "Latin script",
  ur: "Urdu script",
  auto: "Detect automatically",
};

export default function ImportLanguageDialog({
  file,
  initialLanguage,
  onCancel,
  onConfirm,
}: ImportLanguageDialogProps) {
  const { t } = useI18n();
  // Every language is on the picker now, so the last choice is always valid.
  const defaultChoice = initialLanguage;
  const [selected, setSelected] = useState<TranscriptLanguage>(defaultChoice);
  const optionRefs = useRef(new Map<TranscriptLanguage, HTMLButtonElement>());

  // Focus the chosen tile so arrows / Enter work straight away.
  useEffect(() => {
    optionRefs.current.get(defaultChoice)?.focus();
  }, [defaultChoice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter") {
        // Enter on Cancel / Close presses that button, not Start.
        const focused = document.activeElement as HTMLElement | null;
        if (
          focused?.tagName === "BUTTON" &&
          focused.getAttribute("role") !== "radio"
        )
          return;
        e.preventDefault();
        onConfirm(selected);
      } else if (
        e.key === "ArrowRight" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowUp"
      ) {
        // Radio-group arrows walk the options in reading order: the main
        // Indian cards (two per row, so up / down jump a row), then the chips.
        e.preventDefault();
        const order = OPTION_ORDER;
        const i = order.indexOf(selected);
        const inGrid = MAIN_INDIAN.includes(selected);
        const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
        const size = vertical && inGrid ? 2 : 1;
        const step =
          e.key === "ArrowRight" || e.key === "ArrowDown" ? size : -size;
        const next = order[Math.min(order.length - 1, Math.max(0, i + step))];
        setSelected(next);
        optionRefs.current.get(next)?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel, onConfirm, selected]);

  const renderChip = (id: TranscriptLanguage) => {
    const info = TRANSCRIPT_LANGUAGES[id];
    const isSelected = selected === id;
    return (
      <button
        key={id}
        ref={(el) => {
          if (el) optionRefs.current.set(id, el);
          else optionRefs.current.delete(id);
        }}
        type="button"
        role="radio"
        aria-checked={isSelected}
        tabIndex={isSelected ? 0 : -1}
        data-language-option={id}
        title={info.description}
        onClick={() => setSelected(id)}
        onDoubleClick={() => onConfirm(id)}
        className={`flex h-8 cursor-pointer items-center gap-1.5 rounded-full border pl-1 pr-3 text-[12.5px] font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-neutral-900/30 dark:focus-visible:ring-neutral-100/30 ${
          id === "auto" ? "ml-auto" : ""
        } ${
          isSelected
            ? "border-neutral-950 bg-neutral-950 text-white dark:border-neutral-50 dark:bg-neutral-50 dark:text-neutral-950"
            : "border-neutral-200 bg-white text-neutral-800 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60"
        }`}
      >
        <LanguageGlyph
          id={id}
          size="sm"
          className={
            isSelected
              ? "bg-white/15 dark:bg-neutral-950/10"
              : "bg-neutral-100 dark:bg-neutral-800"
          }
        />
        {info.shortLabel}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-language-title"
      data-testid="import-language-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-[440px] overflow-hidden rounded-3xl border border-neutral-200/80 bg-white shadow-2xl shadow-neutral-950/15 dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-black/60">
        <div className="flex items-start justify-between gap-3 px-6 pt-6">
          <div className="min-w-0">
            <p className="truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500 dark:text-neutral-400">
              {file.name}
            </p>
            <h2
              id="import-language-title"
              className="mt-1.5 text-xl font-semibold tracking-tight text-neutral-950 dark:text-neutral-50"
            >
              Choose spoken language
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close language picker"
            onClick={onCancel}
            className="-mr-1.5 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <X size={16} />
          </button>
        </div>

        <div
          role="radiogroup"
          aria-label="Spoken language"
          className="px-6 pt-5"
        >
          <p className="mb-2 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
            {t("language.indian")}
          </p>
          <div className="grid grid-cols-2 gap-2">
            {MAIN_INDIAN.map((id) => {
              const info = TRANSCRIPT_LANGUAGES[id];
              const isSelected = selected === id;
              const subtitle = COMPACT_DESCRIPTIONS[id] ?? info.description;
              return (
                <button
                  key={id}
                  ref={(el) => {
                    if (el) optionRefs.current.set(id, el);
                    else optionRefs.current.delete(id);
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  data-language-option={id}
                  onClick={() => setSelected(id)}
                  onDoubleClick={() => onConfirm(id)}
                  className={`flex min-h-[64px] cursor-pointer items-center gap-3 rounded-2xl border px-3 py-2.5 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-neutral-900/30 dark:focus-visible:ring-neutral-100/30 ${
                    isSelected
                      ? "border-neutral-950 bg-neutral-950 text-white dark:border-neutral-50 dark:bg-neutral-50 dark:text-neutral-950"
                      : "border-neutral-200 bg-white text-neutral-900 hover:border-neutral-300 hover:bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:border-neutral-700 dark:hover:bg-neutral-800/60"
                  }`}
                >
                  <LanguageGlyph
                    id={id}
                    className={
                      isSelected
                        ? "bg-white/15 dark:bg-neutral-950/10"
                        : "bg-neutral-100 dark:bg-neutral-800"
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold leading-tight">
                      {info.shortLabel}
                    </span>
                    <span
                      className={`mt-0.5 block truncate text-[11px] ${
                        isSelected
                          ? "text-white/70 dark:text-neutral-950/60"
                          : "text-neutral-500 dark:text-neutral-400"
                      }`}
                    >
                      {subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <p className="mb-2 mt-4 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
            {t("language.moreIndian")}
            <BetaBadge />
          </p>
          <div className="flex flex-wrap gap-1.5">
            {BETA_INDIAN.map(renderChip)}
          </div>

          <p className="mb-2 mt-4 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
            {t("language.international")}
          </p>
          {/* Smaller chips: the international list is the long tail. */}
          <div className="flex flex-wrap gap-1.5">
            {[...INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER, "auto" as const].map(
              renderChip,
            )}
          </div>
        </div>

        <p className="px-6 pt-4 text-xs text-neutral-500 dark:text-neutral-400">
          Original speech, no translation. Hinglish keeps Hindi in Devanagari
          and English words in Latin script.
        </p>

        {/* Secondary action first, primary last and rightmost (macOS order). */}
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-neutral-100 px-6 py-4 dark:border-neutral-800">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 cursor-pointer rounded-full px-4 text-[13px] font-medium text-neutral-700 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selected)}
            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-neutral-950 px-4 text-[13px] font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-50 dark:text-neutral-950 dark:hover:bg-neutral-200"
          >
            Start Transcription
            <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
