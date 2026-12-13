"use client";

import React, { useMemo } from "react";
import { useEditorStore } from "@/lib/store";
import type { Word } from "@/lib/types";

/** A pause at least this long starts a new paragraph in the preview. */
const PARAGRAPH_GAP_S = 1.5;

export const USER_LIVE_PREVIEW_HINT =
  "The rest is still transcribing. You can read and play now; editing opens when it finishes.";

function toParagraphs(words: Word[]): Word[][] {
  const out: Word[][] = [];
  let current: Word[] = [];
  let prevEnd = -Infinity;
  for (const w of words) {
    if (current.length > 0 && w.start - prevEnd >= PARAGRAPH_GAP_S) {
      out.push(current);
      current = [];
    }
    current.push(w);
    prevEnd = w.end;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * Read-only transcript shown while a local engine is still decoding. It only
 * reads `previewWords`; nothing here edits, cuts or saves. Clicking a word
 * seeks the player there.
 */
export function LiveTranscriptPreview() {
  const previewWords = useEditorStore((s) => s.previewWords);
  const seekTo = useEditorStore((s) => s.seekTo);
  const paragraphs = useMemo(() => toParagraphs(previewWords), [previewWords]);

  if (previewWords.length === 0) return null;

  return (
    <div data-testid="live-transcript-preview" className="mt-6">
      <p className="mb-4 text-xs text-neutral-500 dark:text-neutral-400">
        {USER_LIVE_PREVIEW_HINT}
      </p>
      <div aria-live="off" className="text-[15px] leading-8 text-neutral-700 dark:text-neutral-300">
        {paragraphs.map((para) => (
          <p key={para[0].id} className="mb-5">
            {para.map((w) => (
              <React.Fragment key={w.id}>
                <span
                  onClick={() => seekTo(w.start)}
                  className="cursor-pointer rounded-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                >
                  {w.text}
                </span>{" "}
              </React.Fragment>
            ))}
          </p>
        ))}
      </div>
    </div>
  );
}
