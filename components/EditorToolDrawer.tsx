"use client";

import { useMemo } from "react";
import { Layers, X } from "lucide-react";
import { useDuplicateTakes } from "@/hooks/useDuplicateTakes";
import { useEditorStore } from "@/lib/store";
import { duplicateBadgeCount } from "@/lib/duplicateTakes";
import DuplicateTakesPanel from "./DuplicateTakesPanel";
import BetaBadge from "./BetaBadge";

/**
 * Right-side docked drawer dedicated exclusively to Duplicate Takes review.
 */
export default function EditorToolDrawer() {
  const status = useEditorStore((s) => s.status);
  const words = useEditorStore((s) => s.words);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const ignoredDuplicateGroupIds = useEditorStore(
    (s) => s.ignoredDuplicateGroupIds
  );
  const activeToolPanel = useEditorStore((s) => s.activeToolPanel);
  const setActiveToolPanel = useEditorStore((s) => s.setActiveToolPanel);

  const { analysis: duplicateAnalysis, analyzing: duplicateAnalyzing } =
    useDuplicateTakes({
      words,
      language: transcriptLanguage,
      ignoredGroupIds: ignoredDuplicateGroupIds,
      enabled: status === "ready",
    });

  // Takes still to remove (else groups to review): the panel headline's number.
  const duplicateCount = useMemo(
    () => duplicateBadgeCount(words, duplicateAnalysis),
    [words, duplicateAnalysis]
  );

  if (status !== "ready" || activeToolPanel !== "duplicates") return null;

  return (
    <aside
      aria-label="Duplicate Takes"
      data-testid="editor-tool-drawer"
      // A third card beside preview and transcript (Paper layout): same
      // radius, border and gutter as the cards in SplitWorkspace.
      className="mx-3 mb-3 flex h-[44vh] shrink-0 flex-col overflow-hidden rounded-2xl border border-neutral-200/80 bg-white shadow-sm shadow-neutral-950/[0.03] sm:mx-4 sm:mb-4 lg:my-4 lg:ml-0 lg:h-auto lg:w-[360px] xl:w-[390px] dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-none"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-neutral-200/80 px-4 dark:border-neutral-800">
        <div className="flex items-center gap-1.5">
          <Layers size={14} className="text-[#6E56CF] dark:text-[#8E7CFF]" />
          <span className="text-[13px] font-semibold tracking-tight text-neutral-950 dark:text-neutral-50">
            Duplicate Takes
          </span>
          <BetaBadge />
          {duplicateCount > 0 && (
            <span className="rounded-full bg-[#6E56CF] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white dark:bg-[#8E7CFF] dark:text-neutral-950">
              {duplicateCount}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-label="Close duplicate takes panel"
          title="Close"
          onClick={() => setActiveToolPanel(null)}
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <DuplicateTakesPanel
          analysis={duplicateAnalysis}
          analyzing={duplicateAnalyzing}
          onClose={() => setActiveToolPanel(null)}
          embedded
        />
      </div>
    </aside>
  );
}
