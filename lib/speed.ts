/**
 * Playback speed, per clip or for the whole video (like a phone editor's clip
 * speed with "Apply to all").
 *
 * Speed lives in original-media time, as regions, rather than on clip ids:
 * clip ids are derived from keep ranges and change with every edit, while a
 * region over source seconds survives cuts, restores and splits. Everything
 * outside a region plays at `defaultSpeed`.
 *
 * Kept free of imports so the Electron bundle can use it (see exportArgs.ts).
 */

export interface SpeedRegion {
  /** Original-media seconds. */
  start: number;
  end: number;
  speed: number;
}

export interface SpeedSettings {
  /** Speed outside every region ("Apply to all clips" sets this). */
  defaultSpeed: number;
  /** Keep the voice's pitch when sped up or slowed down. */
  maintainPitch: boolean;
  /** Sorted, non-overlapping. */
  regions: SpeedRegion[];
}

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const SPEED_PRESETS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export const DEFAULT_SPEED_SETTINGS: SpeedSettings = Object.freeze({
  defaultSpeed: 1,
  maintainPitch: true,
  regions: [],
}) as SpeedSettings;

const EPS = 1e-4;

/** Clamp to the supported range and round to 2 decimals (1.25×, not 1.2500001×). */
export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return Math.round(Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed)) * 100) / 100;
}

/** Speed at original-media time `t`. */
export function speedAt(t: number, settings: SpeedSettings): number {
  for (const r of settings.regions) {
    if (t < r.start - EPS) break;
    if (t < r.end - EPS) return r.speed;
  }
  return settings.defaultSpeed;
}

/** True when anything plays at a speed other than 1×. */
export function hasSpeedChange(settings: SpeedSettings): boolean {
  return (
    Math.abs(settings.defaultSpeed - 1) > EPS ||
    settings.regions.some((r) => Math.abs(r.speed - 1) > EPS)
  );
}

/**
 * Set `[start, end)` to `speed`, replacing whatever regions overlapped it.
 * Neighbouring regions at the same speed merge; a region equal to the default
 * speed is dropped (it would change nothing).
 */
export function setRangeSpeed(
  settings: SpeedSettings,
  start: number,
  end: number,
  speed: number
): SpeedSettings {
  if (!(end - start > EPS)) return settings;
  const s = clampSpeed(speed);
  const out: SpeedRegion[] = [];
  for (const r of settings.regions) {
    if (r.end <= start + EPS || r.start >= end - EPS) {
      out.push(r);
      continue;
    }
    if (r.start < start - EPS) out.push({ ...r, end: start });
    if (r.end > end + EPS) out.push({ ...r, start: end });
  }
  out.push({ start, end, speed: s });
  return { ...settings, regions: normalizeRegions(out, settings.defaultSpeed) };
}

/** "Apply to all clips": one speed everywhere, per-clip speeds cleared. */
export function applySpeedToAll(settings: SpeedSettings, speed: number): SpeedSettings {
  return { ...settings, defaultSpeed: clampSpeed(speed), regions: [] };
}

function normalizeRegions(regions: SpeedRegion[], defaultSpeed: number): SpeedRegion[] {
  const sorted = regions
    .filter((r) => r.end - r.start > EPS && Math.abs(r.speed - defaultSpeed) > EPS)
    .sort((a, b) => a.start - b.start);
  const merged: SpeedRegion[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.end - r.start) <= EPS && Math.abs(last.speed - r.speed) <= EPS) {
      last.end = r.end;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

/** Parse settings from a saved project, falling back to 1× for anything malformed. */
export function sanitizeSpeedSettings(value: unknown): SpeedSettings {
  if (!value || typeof value !== "object") return DEFAULT_SPEED_SETTINGS;
  const v = value as Record<string, unknown>;
  const defaultSpeed = typeof v.defaultSpeed === "number" ? clampSpeed(v.defaultSpeed) : 1;
  const maintainPitch = v.maintainPitch !== false;
  const regions = Array.isArray(v.regions)
    ? v.regions
        .filter(
          (r): r is SpeedRegion =>
            !!r &&
            typeof r === "object" &&
            Number.isFinite((r as SpeedRegion).start) &&
            Number.isFinite((r as SpeedRegion).end) &&
            typeof (r as SpeedRegion).speed === "number"
        )
        .map((r) => ({ start: r.start, end: r.end, speed: clampSpeed(r.speed) }))
    : [];
  return { defaultSpeed, maintainPitch, regions: normalizeRegions(regions, defaultSpeed) };
}

export interface SpeedRange {
  start: number;
  end: number;
  speed: number;
}

/** Split kept ranges where the speed changes, tagging each piece with its speed. */
export function splitRangesBySpeed(
  ranges: ReadonlyArray<{ start: number; end: number }>,
  settings: SpeedSettings
): SpeedRange[] {
  const out: SpeedRange[] = [];
  for (const range of ranges) {
    const cuts = settings.regions
      .flatMap((r) => [r.start, r.end])
      .filter((t) => t > range.start + EPS && t < range.end - EPS)
      .sort((a, b) => a - b);
    let cursor = range.start;
    for (const t of [...cuts, range.end]) {
      if (t - cursor > EPS) {
        const speed = speedAt((cursor + t) / 2, settings);
        const last = out[out.length - 1];
        // Re-join pieces split at a boundary where the speed doesn't change.
        if (last && Math.abs(last.end - cursor) <= EPS && Math.abs(last.speed - speed) <= EPS) {
          last.end = t;
        } else {
          out.push({ start: cursor, end: t, speed });
        }
      }
      cursor = t;
    }
  }
  return out;
}

/** Length of the kept ranges once played at their speeds. */
export function spedUpDuration(
  ranges: ReadonlyArray<{ start: number; end: number }>,
  settings: SpeedSettings
): number {
  return splitRangesBySpeed(ranges, settings).reduce(
    (sum, r) => sum + (r.end - r.start) / r.speed,
    0
  );
}

/**
 * Original-media time → output time, given the kept ranges (sorted) and
 * speeds. Times inside a cut map to the end of the output before it.
 */
export function originalToOutputTime(
  t: number,
  keepRanges: ReadonlyArray<{ start: number; end: number }>,
  settings: SpeedSettings
): number {
  let out = 0;
  for (const r of splitRangesBySpeed(keepRanges, settings)) {
    if (t <= r.start) break;
    out += (Math.min(t, r.end) - r.start) / r.speed;
    if (t < r.end) break;
  }
  return out;
}

/**
 * ffmpeg audio filters that change tempo by `speed`.
 *
 * Pitch kept: `atempo`, chained so each stage stays inside 0.5–2, where it
 * sounds cleanest. Pitch not kept: resample the audio as if it were recorded
 * at a different rate (tape-style, voice goes up or down).
 */
export function audioSpeedFilters(
  speed: number,
  maintainPitch: boolean,
  sampleRate = 48000
): string[] {
  if (Math.abs(speed - 1) <= EPS) return [];
  if (!maintainPitch) {
    // Resample first so the source's own rate (44.1 or 48 kHz) doesn't skew
    // the pitch change.
    return [
      `aresample=${sampleRate}`,
      `asetrate=${Math.round(sampleRate * speed)}`,
      `aresample=${sampleRate}`,
    ];
  }
  const out: string[] = [];
  let rest = speed;
  while (rest > 2 + EPS) {
    out.push("atempo=2");
    rest /= 2;
  }
  while (rest < 0.5 - EPS) {
    out.push("atempo=0.5");
    rest /= 0.5;
  }
  out.push(`atempo=${+rest.toFixed(6)}`);
  return out;
}
