/**
 * ffmpeg argument building shared by both media engines: ffmpeg.wasm in the
 * renderer (`lib/ffmpeg.ts`) and the bundled native binary the desktop app runs
 * from its main process (`electron/media.ts`).
 *
 * Kept free of imports other than ./speed (itself import-free), and not even
 * ./types, which pulls in browser-only modules, so the Electron bundle can
 * compile it unchanged — the main process builds its own argv from a
 * validated request rather than running whatever the renderer sends.
 */

import { audioSpeedFilters, MAX_SPEED, MIN_SPEED } from "./speed";

/** Same shape as `TimeRange` in ./types: [start, end) in original media seconds. */
export interface TimeRange {
  start: number;
  end: number;
  /** Playback speed of this range in the output (1 when absent). */
  speed?: number;
  /**
   * Regenerate Speech: take this range's audio from the voice track (input 1)
   * instead of the original, starting `offset` seconds into the track and
   * played `stretch`× (pitch kept) to fit. See lib/regenerate.ts.
   */
  voice?: { offset: number; stretch: number };
}

/** Container / codec presets for video export. */
export type VideoExportFormat = "mp4" | "webm";

/**
 * Target size, as the length of the frame's short side — so "1080" is
 * 1920×1080 for landscape and 1080×1920 for a vertical phone video.
 * `"original"` keeps the source resolution. Never upscales.
 */
export type VideoExportResolution = "original" | "720" | "1080" | "2160";

/** Container / codec presets for audio-only export. */
export type AudioExportFormat = "m4a" | "mp3" | "wav";

export interface VideoExportOptions {
  /** When false, render a silent video (source has no audio track). */
  withAudio?: boolean;
  format?: VideoExportFormat;
  resolution?: VideoExportResolution;
  /** Keep the voice's pitch on sped-up / slowed ranges. Default true. */
  maintainPitch?: boolean;
}

export interface AudioExportOptions {
  format?: AudioExportFormat;
  /** Keep the voice's pitch on sped-up / slowed ranges. Default true. */
  maintainPitch?: boolean;
}

/** `,filter,filter` to append after a range's trim for its speed (empty at 1×). */
function videoSpeedSuffix(r: TimeRange): string {
  const speed = r.speed ?? 1;
  return Math.abs(speed - 1) > 1e-6 ? `,setpts=PTS/${+speed.toFixed(6)}` : "";
}

function audioSpeedSuffix(r: TimeRange, maintainPitch: boolean): string {
  const filters = audioSpeedFilters(r.speed ?? 1, maintainPitch);
  return filters.length ? "," + filters.join(",") : "";
}

/** Input index of the voice track when a plan reads one. */
export const VOICE_TRACK_INPUT = 1;

/** Upper bound on a voice-track stretch (lib/regenerate.ts MAX_STRETCH, with headroom). */
const MAX_VOICE_STRETCH = 2;

/**
 * One range's audio branch. Original audio: trim input 0. Regenerated audio:
 * trim the voice track, fit it with a pitch-kept speed-up, then pad/trim to
 * the exact length the video piece has, so A/V never drift across segments.
 */
function audioBranch(r: TimeRange, i: number, maintainPitch: boolean, source = "[0:a]"): string {
  const s = r.start.toFixed(3);
  const e = r.end.toFixed(3);
  if (!r.voice) {
    return `${source}atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS${audioSpeedSuffix(r, maintainPitch)}[a${i}]`;
  }
  const speed = r.speed ?? 1;
  const { offset, stretch } = r.voice;
  // Trim with the same rounded bounds the video uses, so lengths agree.
  const len = Number(e) - Number(s);
  const from = offset;
  const to = offset + len * stretch;
  const tempo = maintainPitch
    ? audioSpeedFilters(stretch * speed, true)
    : [...audioSpeedFilters(stretch, true), ...audioSpeedFilters(speed, false)];
  const out = len / speed;
  return (
    `[${VOICE_TRACK_INPUT}:a]atrim=start=${from.toFixed(6)}:end=${to.toFixed(6)},asetpts=PTS-STARTPTS` +
    (tempo.length ? "," + tempo.join(",") : "") +
    `,apad,atrim=end=${out.toFixed(6)}[a${i}]`
  );
}

/**
 * Below this many ranges every trim reads the input stream directly.
 * Measured on a 10-minute 1080p clip: 10 ranges 57 s, 100 ranges 84 s, 300
 * ranges 298 s, because every decoded frame visits every trim branch.
 */
export const DIRECT_TRIM_LIMIT = 32;

/**
 * Where each range's trim reads from. With many ranges, a first trim cuts the
 * input into about √n coarse groups (timestamps untouched), each split once
 * per range in it, so a frame visits about 2√n trims instead of n. The fine
 * trims keep the exact bounds they would have had on the input.
 *
 * `indices` are the ranges that read `stream`; the rest map to nothing.
 */
function trimSources(
  ranges: TimeRange[],
  indices: number[],
  stream: "v" | "a"
): { parts: string[]; source: Map<number, string> } {
  const input = `[0:${stream}]`;
  const source = new Map<number, string>();
  if (indices.length <= DIRECT_TRIM_LIMIT) {
    for (const i of indices) source.set(i, input);
    return { parts: [], source };
  }
  const trim = stream === "v" ? "trim" : "atrim";
  const split = stream === "v" ? "split" : "asplit";
  const size = Math.ceil(Math.sqrt(indices.length));
  const parts: string[] = [];
  for (let g = 0; g * size < indices.length; g++) {
    const members = indices.slice(g * size, (g + 1) * size);
    const from = Math.min(...members.map((i) => ranges[i].start)).toFixed(3);
    const to = Math.max(...members.map((i) => ranges[i].end)).toFixed(3);
    const outs = members.map((i) => `[${stream}g${g}_${i}]`);
    parts.push(
      `${input}${trim}=start=${from}:end=${to},${split}=${members.length}${outs.join("")}`
    );
    members.forEach((i, k) => source.set(i, outs[k]));
  }
  return { parts, source };
}

/** True when any range reads the voice track (the caller must pass it as input 1). */
export function needsVoiceTrack(ranges: TimeRange[]): boolean {
  return ranges.some((r) => r.voice !== undefined);
}

/** H.264 encoders an MP4 export can use. */
export type H264Encoder = "libx264" | "h264_videotoolbox";

/** Engine-specific encoder tuning. */
export interface EncoderTuning {
  /**
   * libx264 preset. The wasm core is single-threaded and memory-bound, so it
   * keeps `ultrafast`; a native encoder can afford a smaller file.
   */
  x264Preset?: "ultrafast" | "superfast" | "veryfast" | "faster" | "fast" | "medium";
  /**
   * MP4 video encoder. `h264_videotoolbox` is the Mac's hardware encoder: as
   * fast as libx264 on an 8-core M1 Pro, 1.5–2.2× faster on 4-core machines,
   * and it leaves the CPU free. Only the desktop app's native engine uses it.
   */
  h264Encoder?: H264Encoder;
}

/**
 * VideoToolbox constant-quality level matched to libx264 `-crf 22`: on a
 * 16 Mb/s 1080p source both land at ~32 MB / 30 s with SSIM 0.982. Constant
 * quality needs Apple Silicon; Intel Macs fail the probe and use libx264.
 */
export const VIDEOTOOLBOX_QUALITY = 65;

/** Everything about an export except where its input and output live. */
export interface ExportPlan {
  /** `-filter_complex` graph. */
  filter: string;
  /** `-map` / `-an` arguments selecting the graph's outputs. */
  streamArgs: string[];
  codecArgs: string[];
  /** Output file extension, without the dot. */
  ext: string;
  mime: string;
}

export const VIDEO_FORMATS: readonly VideoExportFormat[] = ["mp4", "webm"];
export const VIDEO_RESOLUTIONS: readonly VideoExportResolution[] = [
  "original",
  "720",
  "1080",
  "2160",
];
export const AUDIO_FORMATS: readonly AudioExportFormat[] = ["m4a", "mp3", "wav"];

const SHORT_SIDE: Record<Exclude<VideoExportResolution, "original">, number> = {
  "720": 720,
  "1080": 1080,
  "2160": 2160,
};

/** Matches the stream line ffmpeg logs for an input audio track. */
export const AUDIO_STREAM_RE = /Stream #\d+:\d+.*: Audio:/;

export interface FrameRate {
  num: number;
  den: number;
}

/** Matches the stream line ffmpeg logs for an input video track (not cover art). */
const VIDEO_STREAM_RE = /Stream #\d+:\d+.*: Video:/;

/** NTSC rates ffmpeg prints rounded to two decimals. */
const NTSC_BASES = [24, 30, 48, 60, 120, 240];

function rateFromPrinted(value: string): FrameRate | null {
  const kilo = value.endsWith("k");
  const n = Number(kilo ? value.slice(0, -1) : value) * (kilo ? 1000 : 1);
  if (!Number.isFinite(n) || n <= 0) return null;
  for (const base of NTSC_BASES) {
    if (Math.abs(n - (base * 1000) / 1001) < 0.006) return { num: base * 1000, den: 1001 };
  }
  if (Number.isInteger(n)) return { num: n, den: 1 };
  return { num: Math.round(n * 100), den: 100 };
}

/**
 * Frame rate from an ffmpeg input stream line. Prefers `tbr` (the stream's
 * nominal rate, which Blender also uses) over the average `fps`, which drifts
 * for variable-frame-rate phone video.
 */
export function parseVideoFrameRate(line: string): FrameRate | null {
  if (!VIDEO_STREAM_RE.test(line) || line.includes("attached pic")) return null;
  const tbr = line.match(/, ([\d.]+k?) tbr\b/);
  const fps = line.match(/, ([\d.]+k?) fps\b/);
  return rateFromPrinted((tbr ?? fps)?.[1] ?? "");
}

/**
 * Scale filter that brings the frame's short side down to the target, keeping
 * the aspect ratio and even dimensions (required by libx264 / libvpx). Sources
 * already at or below the target pass through unscaled.
 *
 * Capping the short side rather than the height is what keeps "1080p" of a
 * vertical 2160×3840 phone video at 1080×1920 instead of 608×1080. Plain
 * arithmetic (no `-2` sentinels inside expressions), so the wasm core's
 * ffmpeg 5.1 evaluates it exactly like the native 6.x–7.x builds.
 */
export function scaleFilter(resolution: VideoExportResolution): string | null {
  if (resolution === "original") return null;
  const k = `min(1,${SHORT_SIDE[resolution]}/min(iw,ih))`;
  return `scale=w='trunc(iw*${k}/2)*2':h='trunc(ih*${k}/2)*2'`;
}

/**
 * Resolution an export starts at: 1080p for anything larger, the source size
 * otherwise. Most exports end up on screens and social feeds where 4K buys
 * nothing, and rendering 4K is 4× the pixels — about 3.7× slower in practice.
 * Unknown dimensions (0×0) default to 1080p, which never upscales anyway.
 */
export function defaultExportResolution(width: number, height: number): VideoExportResolution {
  const shortSide = Math.min(width, height);
  return shortSide > 0 && shortSide <= SHORT_SIDE["1080"] ? "original" : "1080";
}

/**
 * Keep only `keepRanges` of the original media and concatenate them.
 * Re-encodes so cuts land exactly on word boundaries rather than keyframes.
 * `withAudio: false` renders a silent source, whose missing [0:a] would
 * otherwise fail the whole filtergraph.
 */
export function buildVideoExport(
  keepRanges: TimeRange[],
  {
    withAudio = true,
    format = "mp4",
    resolution = "original",
    maintainPitch = true,
  }: VideoExportOptions = {},
  { x264Preset = "ultrafast", h264Encoder = "libx264" }: EncoderTuning = {}
): ExportPlan {
  const scale = scaleFilter(resolution);
  const all = keepRanges.map((_, i) => i);
  const video = trimSources(keepRanges, all, "v");
  const audio = withAudio
    ? trimSources(
        keepRanges,
        all.filter((i) => !keepRanges[i].voice),
        "a"
      )
    : { parts: [], source: new Map<number, string>() };
  const parts: string[] = [...video.parts, ...audio.parts];
  const labels: string[] = [];
  keepRanges.forEach((r, i) => {
    const s = r.start.toFixed(3);
    const e = r.end.toFixed(3);
    parts.push(
      `${video.source.get(i)}trim=start=${s}:end=${e},setpts=PTS-STARTPTS${videoSpeedSuffix(r)}[v${i}]`
    );
    labels.push(`[v${i}]`);
    if (withAudio) {
      parts.push(audioBranch(r, i, maintainPitch, audio.source.get(i)));
      labels[labels.length - 1] += `[a${i}]`;
    }
  });
  let filter =
    parts.join(";") +
    `;${labels.join("")}concat=n=${keepRanges.length}:v=1:a=${
      withAudio ? 1 : 0
    }[outv]${withAudio ? "[outa]" : ""}`;
  const videoMap = scale ? "[vout]" : "[outv]";
  if (scale) {
    filter += `;[outv]${scale}[vout]`;
  }

  // yuv420p: a 10-bit or 4:2:2 source (HEVC from a phone, ProRes) otherwise
  // carries its pixel format through, and High10 / 4:2:2 H.264 or VP9 profile 2
  // doesn't play in QuickTime or most browsers.
  const codecArgs =
    format === "webm"
      ? [
          "-c:v",
          "libvpx-vp9",
          "-crf",
          "35",
          "-b:v",
          "0",
          "-row-mt",
          "1",
          "-cpu-used",
          "8",
          "-pix_fmt",
          "yuv420p",
          ...(withAudio ? ["-c:a", "libopus", "-b:a", "128k"] : []),
        ]
      : [
          ...(h264Encoder === "h264_videotoolbox"
            ? ["-c:v", "h264_videotoolbox", "-q:v", String(VIDEOTOOLBOX_QUALITY)]
            : ["-c:v", "libx264", "-preset", x264Preset, "-crf", "22"]),
          "-pix_fmt",
          "yuv420p",
          ...(withAudio ? ["-c:a", "aac", "-b:a", "192k"] : []),
          "-movflags",
          "+faststart",
        ];

  return {
    filter,
    streamArgs: ["-map", videoMap, ...(withAudio ? ["-map", "[outa]"] : ["-an"])],
    codecArgs,
    ext: format === "webm" ? "webm" : "mp4",
    mime: format === "webm" ? "video/webm" : "video/mp4",
  };
}

/**
 * Keep only `keepRanges` of the audio track and concatenate them. Works for
 * both audio projects and the audio track of a video file.
 */
export function buildAudioExport(
  keepRanges: TimeRange[],
  { format = "m4a", maintainPitch = true }: AudioExportOptions = {}
): ExportPlan {
  const audio = trimSources(
    keepRanges,
    keepRanges.map((_, i) => i).filter((i) => !keepRanges[i].voice),
    "a"
  );
  const parts: string[] = [...audio.parts];
  const labels: string[] = [];
  keepRanges.forEach((r, i) => {
    parts.push(audioBranch(r, i, maintainPitch, audio.source.get(i)));
    labels.push(`[a${i}]`);
  });
  const filter = parts.join(";") + `;${labels.join("")}concat=n=${keepRanges.length}:v=0:a=1[outa]`;

  const codecArgs =
    format === "mp3"
      ? ["-c:a", "libmp3lame", "-b:a", "192k"]
      : format === "wav"
        ? ["-c:a", "pcm_s16le"]
        : ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];

  return {
    filter,
    streamArgs: ["-map", "[outa]"],
    codecArgs,
    ext: format,
    mime: format === "mp3" ? "audio/mpeg" : format === "wav" ? "audio/wav" : "audio/mp4",
  };
}

/** Mono 16 kHz float PCM — what Whisper expects and the waveform is drawn from. */
export function extractAudioArgs(input: string, out: string): string[] {
  return ["-i", input, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-y", out];
}

/**
 * A short clip of the audio track as 24 kHz mono PCM16 WAV: the voice
 * reference Regenerate Speech clones from. Seeking before `-i` keeps it fast
 * on long files.
 */
export function extractClipArgs(input: string, out: string, start: number, end: number): string[] {
  return [
    "-ss",
    Math.max(0, start).toFixed(3),
    "-t",
    Math.max(0.05, end - start).toFixed(3),
    "-i",
    input,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "24000",
    "-c:a",
    "pcm_s16le",
    "-y",
    out,
  ];
}

/** A media export the desktop main process is asked to render. */
export type ExportRequest =
  | {
      kind: "video";
      keepRanges: TimeRange[];
      editedDuration: number;
      options: Required<VideoExportOptions>;
      /** PCM16 WAV the ranges' `voice` read from (Regenerate Speech). */
      voiceTrack?: Uint8Array;
    }
  | {
      kind: "audio";
      keepRanges: TimeRange[];
      editedDuration: number;
      options: Required<AudioExportOptions>;
      voiceTrack?: Uint8Array;
    };

/** Cap on a voice track crossing the IPC boundary (≈ 1 h of 24 kHz mono). */
export const MAX_VOICE_TRACK_BYTES = 200 * 1024 * 1024;

function parseVoiceTrack(value: unknown): Uint8Array | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!(value instanceof Uint8Array)) return null;
  if (value.byteLength < 44 || value.byteLength > MAX_VOICE_TRACK_BYTES) return null;
  const tag = (o: number) =>
    String.fromCharCode(value[o], value[o + 1], value[o + 2], value[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  return value;
}

/**
 * More ranges than anyone produces by hand, and still far below what the
 * filtergraph (one trim branch per range) can be asked to parse.
 */
export const MAX_EXPORT_RANGES = 20_000;

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Validate an export request that crossed a process boundary. Returns null for
 * anything malformed, so the main process never builds a filtergraph out of
 * values it hasn't checked.
 */
export function parseExportRequest(value: unknown): ExportRequest | null {
  if (!value || typeof value !== "object") return null;
  const {
    kind,
    keepRanges,
    editedDuration,
    options,
    voiceTrack: rawVoice,
  } = value as Record<string, unknown>;
  const voiceTrack = parseVoiceTrack(rawVoice);
  if (voiceTrack === null) return null;
  if (kind !== "video" && kind !== "audio") return null;
  if (!isFiniteNonNegative(editedDuration)) return null;
  if (!Array.isArray(keepRanges)) return null;
  if (keepRanges.length === 0 || keepRanges.length > MAX_EXPORT_RANGES) return null;
  const ranges: TimeRange[] = [];
  let previousEnd = 0;
  for (const range of keepRanges) {
    if (!range || typeof range !== "object") return null;
    const { start, end, speed, voice } = range as Record<string, unknown>;
    if (!isFiniteNonNegative(start) || !isFiniteNonNegative(end)) return null;
    if (end <= start || start < previousEnd) return null;
    if (
      speed !== undefined &&
      (typeof speed !== "number" ||
        !Number.isFinite(speed) ||
        speed < MIN_SPEED ||
        speed > MAX_SPEED)
    ) {
      return null;
    }
    let parsedVoice: TimeRange["voice"];
    if (voice !== undefined) {
      if (!voice || typeof voice !== "object") return null;
      const { offset, stretch } = voice as Record<string, unknown>;
      if (!isFiniteNonNegative(offset)) return null;
      if (
        typeof stretch !== "number" ||
        !Number.isFinite(stretch) ||
        stretch < 1 ||
        stretch > MAX_VOICE_STRETCH
      ) {
        return null;
      }
      parsedVoice = { offset, stretch };
    }
    previousEnd = end;
    ranges.push({
      start,
      end,
      ...(speed === undefined ? {} : { speed }),
      ...(parsedVoice ? { voice: parsedVoice } : {}),
    });
  }
  // Voiced ranges and the voice track come together or not at all.
  if (ranges.some((r) => r.voice) !== (voiceTrack !== undefined)) return null;
  const voice = voiceTrack ? { voiceTrack } : {};
  if (!options || typeof options !== "object") return null;
  const opts = options as Record<string, unknown>;
  if (opts.maintainPitch !== undefined && typeof opts.maintainPitch !== "boolean") return null;
  const maintainPitch = opts.maintainPitch !== false;
  if (kind === "video") {
    const { withAudio, format, resolution } = opts;
    if (typeof withAudio !== "boolean") return null;
    if (!withAudio && voiceTrack) return null;
    if (!VIDEO_FORMATS.includes(format as VideoExportFormat)) return null;
    if (!VIDEO_RESOLUTIONS.includes(resolution as VideoExportResolution)) return null;
    return {
      kind,
      keepRanges: ranges,
      editedDuration,
      options: {
        withAudio,
        format: format as VideoExportFormat,
        resolution: resolution as VideoExportResolution,
        maintainPitch,
      },
      ...voice,
    };
  }
  if (!AUDIO_FORMATS.includes(opts.format as AudioExportFormat)) return null;
  return {
    kind,
    keepRanges: ranges,
    editedDuration,
    options: { format: opts.format as AudioExportFormat, maintainPitch },
    ...voice,
  };
}

/**
 * Incremental parser for `-progress pipe:1` output: `key=value` lines, one
 * block per update, each closed by `progress=continue` (or `progress=end` once
 * the encode is done). Calls `onTime` with the output timestamp in seconds.
 *
 * `out_time_us` reads `N/A` before the first frame and can be negative while
 * the muxer settles its start time; both are ignored rather than reported as 0.
 */
export function createProgressParser(
  onTime: (seconds: number) => void,
  onEnd?: () => void
): (chunk: string) => void {
  let pending = "";
  return (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      if (key === "out_time_us" || key === "out_time_ms") {
        // Despite the name, out_time_ms is also microseconds (an old ffmpeg
        // bug kept for compatibility); prefer _us but accept either.
        const us = Number(value);
        if (Number.isFinite(us) && us >= 0) onTime(us / 1e6);
      } else if (key === "progress" && value === "end") {
        onEnd?.();
      }
    }
  };
}

/** Progress ratio for an output timestamp, clamped to [0, 1]. */
export function progressRatio(seconds: number, editedDuration: number): number {
  return Math.max(0, Math.min(1, seconds / Math.max(0.001, editedDuration)));
}
