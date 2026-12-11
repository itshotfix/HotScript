"use client";

import { useEditorStore } from "@/lib/store";
import Image from "next/image";
import logo from "@/assets/logo.png";
import logoDark from "@/assets/logo-dark.png";
import { useWindowChrome } from "@/hooks/useWindowChrome";
import { useI18n } from "./I18nProvider";
import MadeForIndia from "./MadeForIndia";
import { formatTime } from "@/lib/edits";
import { TRANSCRIPT_LANGUAGES } from "@/lib/languages";

function truncateMiddle(value: string, maxLength = 40): string {
  if (value.length <= maxLength) return value;
  const ellipsis = "...";
  const charsToShow = maxLength - ellipsis.length;
  const frontChars = Math.ceil(charsToShow / 2);
  const backChars = Math.floor(charsToShow / 2);
  return `${value.slice(0, frontChars)}${ellipsis}${value.slice(value.length - backChars)}`;
}

export default function TopBar({ children }: { children?: React.ReactNode }) {
  const { t } = useI18n();
  const { draggable, trafficLights } = useWindowChrome();
  const videoFile = useEditorStore((s) => s.videoFile);
  const reset = useEditorStore((s) => s.reset);
  const duration = useEditorStore((s) => s.duration);
  const transcriptLanguage = useEditorStore((s) => s.transcriptLanguage);
  const meta = [
    duration > 0 ? formatTime(duration) : null,
    TRANSCRIPT_LANGUAGES[transcriptLanguage]?.shortLabel ?? null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <header
      className={`flex h-13 shrink-0 items-center gap-2 border-b border-neutral-200/70 bg-white/80 pr-3 backdrop-blur-xl transition-[padding-left] duration-200 ease-out dark:border-neutral-800/80 dark:bg-neutral-950/80 ${
        draggable ? "app-drag" : ""
      } ${trafficLights ? "pl-22" : "pl-3"}`}
    >
      <button
        onClick={reset}
        title={t("topbar.startOver")}
        className="app-no-drag flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
      >
        {/* Light tile in dark mode: the dark app-icon tile vanishes there. */}
        <Image
          src={logo}
          alt="HotScript"
          width={20}
          height={20}
          priority
          className="rounded-sm dark:hidden"
        />
        <Image
          src={logoDark}
          alt="HotScript"
          width={20}
          height={20}
          priority
          className="hidden rounded-sm dark:block"
        />
      </button>
      {videoFile ? (
        // In a project the file is the title (left, like a document window):
        // name over duration and spoken language.
        <div className="flex min-w-0 flex-col leading-tight" title={videoFile.name}>
          <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-neutral-950 dark:text-neutral-50">
            {truncateMiddle(videoFile.name, 48)}
          </span>
          {meta && (
            <span className="truncate text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">
              {meta}
            </span>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-0.5 leading-none">
          <span className="text-[15px] font-semibold leading-none tracking-[-0.02em] text-neutral-950 dark:text-neutral-50">
            HotScript<span className="text-[#E5484D]">.</span>
          </span>
          <MadeForIndia />
        </div>
      )}

      <div className="app-no-drag ml-auto flex items-center gap-1">
        {children}
      </div>
    </header>
  );
}
