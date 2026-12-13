/**
 * Clip speed: regions in original-media time, splitting kept ranges, output
 * time mapping, ffmpeg filters and export-request validation.
 *
 * Run: npx tsx tests/speed-test.ts
 */
import {
  applySpeedToAll,
  audioSpeedFilters,
  DEFAULT_SPEED_SETTINGS,
  hasSpeedChange,
  originalToOutputTime,
  sanitizeSpeedSettings,
  setRangeSpeed,
  spedUpDuration,
  speedAt,
  splitRangesBySpeed,
} from "../lib/speed";
import { buildAudioExport, buildVideoExport, parseExportRequest } from "../lib/exportArgs";

let failures = 0;
function check(cond: boolean, msg: string) {
  if (cond) {
    console.log(`PASS: ${msg}`);
  } else {
    failures++;
    console.error(`FAIL: ${msg}`);
  }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

// Regions
let s = setRangeSpeed(DEFAULT_SPEED_SETTINGS, 2, 5, 1.5);
check(
  speedAt(1, s) === 1 && speedAt(3, s) === 1.5 && speedAt(5, s) === 1,
  "one clip at 1.5×, rest at 1×"
);
s = setRangeSpeed(s, 4, 8, 2);
check(
  JSON.stringify(s.regions) ===
    JSON.stringify([
      { start: 2, end: 4, speed: 1.5 },
      { start: 4, end: 8, speed: 2 },
    ]),
  "overlapping clip speed replaces the overlap"
);
s = setRangeSpeed(s, 4, 8, 1.5);
check(
  JSON.stringify(s.regions) === JSON.stringify([{ start: 2, end: 8, speed: 1.5 }]),
  "same-speed neighbours merge"
);
s = setRangeSpeed(s, 2, 8, 1);
check(
  s.regions.length === 0 && !hasSpeedChange(s),
  "setting a clip back to the default drops its region"
);
check(
  setRangeSpeed(DEFAULT_SPEED_SETTINGS, 0, 1, 9).regions[0].speed === 4,
  "speed is clamped to 4×"
);

// Apply to all
const all = applySpeedToAll(setRangeSpeed(DEFAULT_SPEED_SETTINGS, 2, 5, 1.5), 1.25);
check(all.defaultSpeed === 1.25 && all.regions.length === 0, "Apply to all clears clip speeds");
check(all.maintainPitch === true, "Apply to all keeps the pitch setting");

// Splitting kept ranges
const keeps = [
  { start: 0, end: 4 },
  { start: 6, end: 10 },
];
const clip = setRangeSpeed(DEFAULT_SPEED_SETTINGS, 2, 8, 2);
const parts = splitRangesBySpeed(keeps, clip);
check(
  JSON.stringify(parts) ===
    JSON.stringify([
      { start: 0, end: 2, speed: 1 },
      { start: 2, end: 4, speed: 2 },
      { start: 6, end: 8, speed: 2 },
      { start: 8, end: 10, speed: 1 },
    ]),
  "kept ranges split where speed changes"
);
check(
  near(spedUpDuration(keeps, clip), 2 + 1 + 1 + 2),
  "output length counts each piece at its speed"
);
check(
  near(originalToOutputTime(3, keeps, clip), 2.5),
  "time inside a 2× piece maps to half its offset"
);
check(
  near(originalToOutputTime(5, keeps, clip), 3),
  "time in a cut maps to the end of the output before it"
);
check(near(originalToOutputTime(9, keeps, clip), 5), "time after a cut and a 2× piece");

// ffmpeg audio filters
check(audioSpeedFilters(1, true).length === 0, "1× needs no filter");
check(
  JSON.stringify(audioSpeedFilters(1.5, true)) === JSON.stringify(["atempo=1.5"]),
  "1.5× pitch kept: one atempo"
);
check(
  JSON.stringify(audioSpeedFilters(3, true)) === JSON.stringify(["atempo=2", "atempo=1.5"]),
  "3× chains atempo inside 0.5–2"
);
check(
  JSON.stringify(audioSpeedFilters(0.25, true)) === JSON.stringify(["atempo=0.5", "atempo=0.5"]),
  "0.25× chains atempo"
);
check(
  JSON.stringify(audioSpeedFilters(2, false)) ===
    JSON.stringify(["aresample=48000", "asetrate=96000", "aresample=48000"]),
  "pitch not kept: tape-style resample"
);

// Export graphs
const v = buildVideoExport(
  [
    { start: 0, end: 2, speed: 2 },
    { start: 3, end: 4 },
  ],
  { maintainPitch: true }
);
check(v.filter.includes("setpts=PTS-STARTPTS,setpts=PTS/2[v0]"), "video range at 2× gets setpts");
check(v.filter.includes("asetpts=PTS-STARTPTS,atempo=2[a0]"), "audio range at 2× gets atempo");
check(v.filter.includes("setpts=PTS-STARTPTS[v1]"), "1× range unchanged");
const a = buildAudioExport([{ start: 0, end: 2, speed: 0.5 }], { maintainPitch: false });
check(a.filter.includes("asetrate=24000"), "audio export without pitch keeping slows tape-style");

// Request validation (crosses into the desktop main process)
const base = {
  kind: "video",
  editedDuration: 3,
  options: { withAudio: true, format: "mp4", resolution: "original" },
};
const ok = parseExportRequest({ ...base, keepRanges: [{ start: 0, end: 2, speed: 1.5 }] });
check(
  ok !== null &&
    ok.keepRanges[0].speed === 1.5 &&
    ok.kind === "video" &&
    ok.options.maintainPitch === true,
  "speed and default pitch pass validation"
);
check(
  parseExportRequest({ ...base, keepRanges: [{ start: 0, end: 2, speed: 50 }] }) === null,
  "out-of-range speed rejected"
);
check(
  parseExportRequest({ ...base, keepRanges: [{ start: 0, end: 2, speed: "2;rm" }] }) === null,
  "non-number speed rejected"
);
check(
  parseExportRequest({
    ...base,
    options: { ...base.options, maintainPitch: "yes" },
    keepRanges: [{ start: 0, end: 2 }],
  }) === null,
  "non-boolean maintainPitch rejected"
);

// Saved projects
check(!hasSpeedChange(sanitizeSpeedSettings(undefined)), "older projects load at 1×");
const loaded = sanitizeSpeedSettings({
  defaultSpeed: 1.5,
  maintainPitch: false,
  regions: [{ start: 1, end: 2, speed: 1.5 }, { start: 3, end: 4, speed: 2 }, null],
});
check(
  loaded.defaultSpeed === 1.5 && !loaded.maintainPitch && loaded.regions.length === 1,
  "saved settings are cleaned on load"
);

if (failures) {
  console.error(`\n${failures} speed test(s) failed`);
  process.exit(1);
}
console.log("\nAll speed tests passed!");
