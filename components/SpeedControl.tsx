"use client";

import { useState } from "react";
import { Gauge } from "lucide-react";
import Popover, { PopoverContent, PopoverTrigger } from "./Popover";
import { useEditorStore } from "@/lib/store";
import { clampSpeed, MAX_SPEED, MIN_SPEED, SPEED_PRESETS, speedAt } from "@/lib/speed";
import { useI18n } from "./I18nProvider";

function formatSpeed(speed: number): string {
  return `${+speed.toFixed(2)}×`;
}

/**
 * Clip speed, like a phone editor's: with a clip selected the presets change
 * that clip; "Apply to all clips" sets the whole video. With no clip selected
 * the control sets the whole video directly. "Maintain audio pitch" keeps the
 * voice from going up (faster) or down (slower).
 */
export default function SpeedControl({
  clip,
  disabled,
}: {
  /** The selected clip (original-media seconds), or null for the whole video. */
  clip: { start: number; end: number } | null;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const speed = useEditorStore((s) => s.speed);
  const [open, setOpen] = useState(false);

  const current = clip ? speedAt((clip.start + clip.end) / 2, speed) : speed.defaultSpeed;
  const mixed = !clip && speed.regions.length > 0;

  const choose = (value: number) => {
    const store = useEditorStore.getState();
    if (clip) store.setRangeSpeed(clip.start, clip.end, value);
    else store.setSpeedForAll(value);
  };

  return (
    <Popover open={open} onOpenChange={setOpen} placement="top-start" backdrop>
      <div className="relative z-30 shrink-0">
        <PopoverTrigger>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setOpen((v) => !v)}
            aria-haspopup="dialog"
            aria-expanded={open}
            title={clip ? t("timeline.speedTitle") : t("timeline.speedTitleAll")}
            className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition ${
              disabled
                ? "cursor-not-allowed text-neutral-300 dark:text-neutral-600"
                : "cursor-pointer text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900 active:scale-[0.97] dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
            }`}
          >
            <Gauge size={13} />
            <span className="hidden sm:inline">{t("timeline.speed")}</span>
            <span className="font-mono tabular-nums text-[11px] text-neutral-500 dark:text-neutral-400">
              {mixed ? "—" : formatSpeed(current)}
            </span>
          </button>
        </PopoverTrigger>

        <PopoverContent role="dialog" className="z-40 w-64 p-3">
          <p className="mb-2 text-[11px] font-semibold tracking-wide text-neutral-500 dark:text-neutral-400">
            {clip ? t("timeline.speedClip") : t("timeline.speedAll")}
          </p>
          <div className="grid grid-cols-4 gap-1">
            {SPEED_PRESETS.map((p) => {
              const selected = !mixed && Math.abs(p - current) < 1e-3;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => choose(p)}
                  aria-pressed={selected}
                  className={`h-7 cursor-pointer rounded-md text-xs font-medium tabular-nums transition ${
                    selected
                      ? "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900"
                      : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                  }`}
                >
                  {formatSpeed(p)}
                </button>
              );
            })}
            <input
              type="number"
              min={MIN_SPEED}
              max={MAX_SPEED}
              step={0.05}
              key={`${current}-${mixed}`}
              defaultValue={mixed ? undefined : current}
              aria-label={t("timeline.speedCustom")}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  const v = Number((e.target as HTMLInputElement).value);
                  if (Number.isFinite(v) && v > 0) choose(clampSpeed(v));
                }
              }}
              onBlur={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v > 0 && Math.abs(clampSpeed(v) - current) > 1e-3) {
                  choose(clampSpeed(v));
                }
              }}
              className="h-7 w-full rounded-md border border-neutral-200 bg-white px-1.5 text-center text-xs tabular-nums text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
            <input
              type="checkbox"
              checked={speed.maintainPitch}
              onChange={(e) => useEditorStore.getState().setMaintainPitch(e.target.checked)}
              className="h-3.5 w-3.5 accent-neutral-900 dark:accent-neutral-100"
            />
            {t("timeline.maintainPitch")}
          </label>

          {clip && (
            <button
              type="button"
              onClick={() => useEditorStore.getState().setSpeedForAll(current)}
              className="mt-3 h-8 w-full cursor-pointer rounded-full border border-neutral-200 text-xs font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              {t("timeline.speedApplyAll")}
            </button>
          )}
        </PopoverContent>
      </div>
    </Popover>
  );
}
