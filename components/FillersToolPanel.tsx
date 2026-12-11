"use client";

import { useEffect, useMemo, useState } from "react";
import {
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  VolumeX,
  WandSparkles,
} from "lucide-react";
import { useFillerDetection } from "@/hooks/useFillerDetection";
import {
  formatCustomFillerLanguageLabel,
  loadCustomFillers,
  removeCustomFiller,
  subscribeCustomFillers,
  type CustomFillerEntry,
} from "@/lib/customFillers";
import { findSilenceCuts } from "@/lib/silences";
import { useEditorStore } from "@/lib/store";
import { useSilenceRanges } from "@/hooks/useSilenceRanges";

export default function FillersToolPanel() {
  const words = useEditorStore((s) => s.words);
  const manualCuts = useEditorStore((s) => s.manualCuts);
  const projectRules = useEditorStore((s) => s.projectFillerRules);
  const removeProjectFillerRule = useEditorStore(
    (s) => s.removeProjectFillerRule
  );
  const bumpFillerPrefsVersion = useEditorStore(
    (s) => s.bumpFillerPrefsVersion
  );
  const cutRanges = useEditorStore((s) => s.cutRanges);
  const restoreRanges = useEditorStore((s) => s.restoreRanges);
  const removeFillerCandidates = useEditorStore(
    (s) => s.removeFillerCandidates
  );
  const restoreFillerCategory = useEditorStore((s) => s.restoreFillerCategory);
  const undo = useEditorStore((s) => s.undo);

  const {
    confirmedActive,
    possibleActive,
    confirmedRemovedRecords,
    possibleRemovedRecords,
  } = useFillerDetection();

  const [personal, setPersonal] = useState<CustomFillerEntry[]>(() =>
    loadCustomFillers()
  );
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<{ text: string; undoable: boolean } | null>(
    null
  );

  const showToast = (text: string, undoable = true) => {
    setToast({ text, undoable });
  };

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    return subscribeCustomFillers(() => {
      setPersonal([...loadCustomFillers()]);
    });
  }, []);

  const { ranges: silenceRanges, minSeconds: minSilenceSeconds } =
    useSilenceRanges();
  const silenceCuts = useMemo(
    () => findSilenceCuts(words, manualCuts),
    [words, manualCuts]
  );

  const allPersonal = useMemo(
    () => [...projectRules, ...personal],
    [projectRules, personal]
  );

  const filteredPersonal = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allPersonal;
    return allPersonal.filter(
      (e) =>
        e.expression.toLowerCase().includes(q) ||
        e.normalized.includes(q) ||
        formatCustomFillerLanguageLabel(e.language).toLowerCase().includes(q) ||
        e.language.toLowerCase().includes(q)
    );
  }, [allPersonal, query]);

  const confirmedCount = confirmedActive.length;
  const possibleCount = possibleActive.length;
  const hasRestorables =
    confirmedRemovedRecords.length > 0 ||
    possibleRemovedRecords.length > 0 ||
    silenceCuts.length > 0;

  return (
    <div
      data-testid="fillers-tool-panel"
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Primary & Secondary Cleanup Actions */}
      <div className="space-y-2 border-b border-neutral-200/80 px-3.5 py-3 dark:border-neutral-800">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={confirmedCount === 0}
            onClick={() => {
              const { removedWords } = removeFillerCandidates(confirmedActive);
              showToast(
                `Removed ${removedWords || confirmedCount} confirmed filler${(removedWords || confirmedCount) === 1 ? "" : "s"}.`
              );
            }}
            className="flex cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-left text-xs font-medium text-neutral-800 transition hover:bg-rose-50/50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Sparkles size={13} className="shrink-0 text-rose-500" />
              <span className="truncate">Remove Confirmed</span>
            </span>
            <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
              {confirmedCount}
            </span>
          </button>

          <button
            type="button"
            disabled={possibleCount === 0}
            onClick={() => {
              const { removedWords, removedGaps } =
                removeFillerCandidates(possibleActive);
              const total = removedWords + removedGaps;
              showToast(
                `Removed ${total || possibleCount} possible filler item${(total || possibleCount) === 1 ? "" : "s"}.`
              );
            }}
            className="flex cursor-pointer items-center justify-between gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-left text-xs font-medium text-neutral-800 transition hover:bg-amber-50/50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800"
          >
            <span className="flex items-center gap-1.5 truncate">
              <WandSparkles size={13} className="shrink-0 text-amber-500" />
              <span className="truncate">Remove Possible</span>
            </span>
            <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
              {possibleCount}
            </span>
          </button>
        </div>

        {(silenceRanges.length > 0 || hasRestorables) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {silenceRanges.length > 0 && (
              <button
                type="button"
                title={`Cut pauses longer than ${minSilenceSeconds}s`}
                onClick={() => {
                  cutRanges(silenceRanges);
                  showToast(
                    `Cut ${silenceRanges.length} silence${silenceRanges.length === 1 ? "" : "s"}.`
                  );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-neutral-200 px-2.5 py-1 text-[11px] font-medium text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <VolumeX size={11} className="text-neutral-400" />
                <span>Cut Silences ({silenceRanges.length})</span>
              </button>
            )}

            {confirmedRemovedRecords.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const { restoredWords } = restoreFillerCategory("confirmed");
                  showToast(
                    `Restored ${restoredWords || confirmedRemovedRecords.length} confirmed filler(s).`
                  );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-neutral-200 px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <RotateCcw size={10} />
                <span>Restore Confirmed ({confirmedRemovedRecords.length})</span>
              </button>
            )}

            {possibleRemovedRecords.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const { restoredWords, restoredGaps } =
                    restoreFillerCategory("possible");
                  const total = restoredWords + restoredGaps;
                  showToast(
                    `Restored ${total || possibleRemovedRecords.length} possible filler(s).`
                  );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-neutral-200 px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <RotateCcw size={10} />
                <span>Restore Possible ({possibleRemovedRecords.length})</span>
              </button>
            )}

            {silenceCuts.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  restoreRanges(silenceCuts);
                  showToast(`Restored ${silenceCuts.length} silence cut(s).`);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-neutral-200 px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <Undo2 size={10} />
                <span>Restore Silences ({silenceCuts.length})</span>
              </button>
            )}
          </div>
        )}

        {toast && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-neutral-950 px-3 py-2 text-[11px] text-white dark:bg-neutral-800">
            <span>{toast.text}</span>
            {toast.undoable && (
              <button
                type="button"
                onClick={() => {
                  undo();
                  setToast(null);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded bg-white/15 px-1.5 py-0.5 font-medium text-white hover:bg-white/25"
              >
                <Undo2 size={10} />
                <span>Undo</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Compact Personal Rules List */}
      <div className="flex items-center justify-between gap-2 border-b border-neutral-200/80 px-3.5 py-2 dark:border-neutral-800">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Custom Fillers
          </span>
          <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
            {allPersonal.length}
          </span>
        </div>

        <div className="relative w-40">
          <Search
            size={12}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-neutral-400"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rules…"
            aria-label="Search custom fillers"
            className="h-8 w-full rounded-full border border-neutral-200 bg-white pr-2 pl-7 text-xs text-neutral-700 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3.5">
        {filteredPersonal.length === 0 ? (
          <p className="rounded-lg border border-dashed border-neutral-200 px-3 py-5 text-center text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
            {allPersonal.length === 0
              ? "Click any word or phrase in the transcript and choose Add to Custom Fillers."
              : `No custom rules match "${query.trim()}".`}
          </p>
        ) : (
          filteredPersonal.map((entry) => {
            const isProject = entry.scope === "project";
            return (
              <div
                key={entry.id}
                data-custom-filler-item
                className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-neutral-900 dark:text-neutral-100">
                    {entry.expression}
                  </span>
                  <span className="shrink-0 rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                    {formatCustomFillerLanguageLabel(entry.language)}
                  </span>
                </div>

                <button
                  type="button"
                  title="Remove rule"
                  aria-label={`Remove ${entry.expression}`}
                  onClick={() => {
                    if (isProject) {
                      removeProjectFillerRule(entry.id);
                    } else {
                      removeCustomFiller(entry.id);
                      bumpFillerPrefsVersion();
                    }
                    showToast(`Removed "${entry.expression}" rule.`, false);
                  }}
                  className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
