"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { FloatingPortal } from "@floating-ui/react";
import {
  Undo2,
  VolumeX,
  WandSparkles,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useFillerDetection } from "@/hooks/useFillerDetection";
import { findDeletedFillerWordIds } from "@/lib/fillers";
import { findSilenceCuts } from "@/lib/silences";
import { useEditorStore } from "@/lib/store";
import { useSilenceRanges } from "@/hooks/useSilenceRanges";
import Popover, { PopoverContent, PopoverTrigger } from "./Popover";
import { useI18n } from "./I18nProvider";

interface ToolItem {
  key: string;
  label: string;
  title: string;
  Icon: LucideIcon;
  count: number;
  alwaysShow?: boolean;
  disabled?: boolean;
  run: () => string;
}

/**
 * Compact ReScript-style Tools popover in the transcript toolbar for bulk
 * filler-word and silence removal/restoration. Actions with zero applicable
 * items are hidden; when none apply, the trigger stays hidden cleanly.
 */
export default function TranscriptToolsMenu() {
  const { t } = useI18n();
  const words = useEditorStore((s) => s.words);
  const manualCuts = useEditorStore((s) => s.manualCuts);
  const restoreWords = useEditorStore((s) => s.restoreWords);
  const cutRanges = useEditorStore((s) => s.cutRanges);
  const restoreRanges = useEditorStore((s) => s.restoreRanges);
  const removeFillerCandidates = useEditorStore(
    (s) => s.removeFillerCandidates
  );
  const restoreFillerCategory = useEditorStore((s) => s.restoreFillerCategory);
  const undo = useEditorStore((s) => s.undo);

  const { confirmedActive, confirmedByWordId, confirmedRemovedRecords } =
    useFillerDetection();

  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  const { ranges: silenceRanges, minSeconds: minSilenceSeconds } =
    useSilenceRanges();
  const silenceCuts = useMemo(
    () => findSilenceCuts(words, manualCuts),
    [words, manualCuts]
  );

  const deletedFillerIds = useMemo(
    () => findDeletedFillerWordIds(words),
    [words]
  );
  const restoreFillerCount =
    confirmedRemovedRecords.length > 0
      ? confirmedRemovedRecords.length
      : deletedFillerIds.length;

  const removeFillersCount = confirmedByWordId.size;

  const availableTools = useMemo<ToolItem[]>(() => {
    if (words.length === 0) return [];
    const items: ToolItem[] = [
      {
        key: "remove-fillers",
        label: t("tools.removeFillers"),
        title:
          removeFillersCount === 0
            ? "No filler words detected"
            : t("tools.removeFillersTitle"),
        Icon: WandSparkles,
        count: removeFillersCount,
        alwaysShow: true,
        disabled: removeFillersCount === 0,
        run: () => {
          const { removedWords } = removeFillerCandidates(confirmedActive);
          const n = removedWords || removeFillersCount;
          return `Removed ${n} filler ${n === 1 ? "word" : "words"}.`;
        },
      },
      {
        key: "restore-fillers",
        label: t("tools.restoreFillers"),
        title: t("tools.restoreFillersTitle"),
        Icon: Undo2,
        count: restoreFillerCount,
        run: () => {
          if (confirmedRemovedRecords.length > 0) {
            const { restoredWords } = restoreFillerCategory("confirmed");
            const n = restoredWords || confirmedRemovedRecords.length;
            return `Restored ${n} filler ${n === 1 ? "word" : "words"}.`;
          }
          restoreWords(deletedFillerIds);
          const n = deletedFillerIds.length;
          return `Restored ${n} filler ${n === 1 ? "word" : "words"}.`;
        },
      },
      {
        key: "remove-silences",
        label: t("tools.removeSilences"),
        title: t("tools.removeSilencesTitle", {
          seconds: minSilenceSeconds,
        }),
        Icon: VolumeX,
        count: silenceRanges.length,
        run: () => {
          cutRanges(silenceRanges);
          const n = silenceRanges.length;
          return `Removed ${n} ${n === 1 ? "silence" : "silences"}.`;
        },
      },
      {
        key: "restore-silences",
        label: t("tools.restoreSilences"),
        title: t("tools.restoreSilencesTitle"),
        Icon: Undo2,
        count: silenceCuts.length,
        run: () => {
          restoreRanges(silenceCuts);
          const n = silenceCuts.length;
          return `Restored ${n} ${n === 1 ? "silence" : "silences"}.`;
        },
      },
    ];
    return items.filter((item) => item.alwaysShow || item.count > 0);
  }, [
    words.length,
    t,
    confirmedActive,
    removeFillersCount,
    confirmedRemovedRecords.length,
    restoreFillerCount,
    deletedFillerIds,
    silenceRanges,
    minSilenceSeconds,
    silenceCuts,
    removeFillerCandidates,
    restoreFillerCategory,
    restoreWords,
    cutRanges,
    restoreRanges,
  ]);

  const totalCount = availableTools.reduce((sum, item) => sum + item.count, 0);

  return (
    <>
      {availableTools.length > 0 && (
        <Popover
          open={open}
          onOpenChange={setOpen}
          placement="bottom-end"
          backdrop
        >
          <div className="relative z-30 shrink-0">
            <PopoverTrigger>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={panelId}
                data-testid="transcript-tools-trigger"
                data-tour="tools"
                title={t("tools.bulk")}
                onClick={() => setOpen((v) => !v)}
                className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs text-neutral-500 transition hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                <Zap size={14} />
                <span className="hidden @xl:inline">{t("common.tools")}</span>
                {totalCount > 0 && (
                  <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[9px] font-medium tabular-nums text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300">
                    {totalCount}
                  </span>
                )}
              </button>
            </PopoverTrigger>

            <PopoverContent
              id={panelId}
              role="menu"
              data-testid="transcript-tools-popover"
              aria-label={t("common.tools")}
              className="z-40 w-64 overflow-hidden p-1"
            >
              {availableTools.map((tool) => {
                const { Icon } = tool;
                return (
                  <button
                    key={tool.key}
                    type="button"
                    role="menuitem"
                    data-tool={tool.key}
                    title={tool.title}
                    disabled={tool.disabled}
                    aria-disabled={tool.disabled ? "true" : undefined}
                    onClick={() => {
                      if (tool.disabled) return;
                      const msg = tool.run();
                      setOpen(false);
                      setToast(msg);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition ${
                      tool.disabled
                        ? "cursor-not-allowed text-neutral-400 opacity-60 dark:text-neutral-500"
                        : "cursor-pointer text-neutral-700 hover:bg-neutral-100/80 dark:text-neutral-200 dark:hover:bg-neutral-700/70"
                    }`}
                  >
                    <Icon size={14} className="shrink-0 text-neutral-400" />
                    <span className="flex-1 truncate">{tool.label}</span>
                    <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300">
                      {tool.count}
                    </span>
                  </button>
                );
              })}
            </PopoverContent>
          </div>
        </Popover>
      )}

      {toast && (
        <FloatingPortal>
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-neutral-200 bg-neutral-900 px-4 py-2 text-xs font-medium text-white shadow-lg dark:border-neutral-700 dark:bg-neutral-100 dark:text-neutral-900"
          >
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => {
                undo();
                setToast(null);
              }}
              className="cursor-pointer font-semibold text-amber-300 underline underline-offset-2 hover:text-amber-200 dark:text-rose-600"
            >
              Undo
            </button>
          </div>
        </FloatingPortal>
      )}
    </>
  );
}
