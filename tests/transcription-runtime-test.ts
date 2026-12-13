/**
 * Cross-platform unit & integration checks for HotScript's local transcription
 * runtime discovery, OS path resolution (macOS, Windows, Linux), engine
 * priority, whisper.cpp JSON conversion, and persistent config storage.
 *
 * Run: npx tsx tests/transcription-runtime-test.ts
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWordsFromWhisperX } from "../lib/hinglish";
import {
  formatTranscriptionPercent,
  mapBackendTranscriptionProgress,
  mapExtractionStageProgress,
  nextInterpolatedProgress,
  USER_TRANSCRIBING_AUDIO,
  USER_TRANSCRIBING_VIDEO,
  USER_TRANSCRIPTION_FAILED_BODY,
  USER_TRANSCRIPTION_FAILED_TITLE,
} from "../lib/transcriptionProgress";
import {
  parseRunnerProgressLine,
  PythonTranscriptionProcessError,
} from "../lib/transcription/adapters/pythonWhisperAdapter";
import { convertWhisperCppJson } from "../lib/transcription/adapters/whisperCppAdapter";
import {
  createErrorId,
  createStageTracker,
  formatDiagnosticsReportText,
  sanitizeDiagnosticText,
  type StageDiagnosticEntry,
} from "../lib/transcription/diagnostics";
import { loadTranscriptionConfig, saveTranscriptionConfig } from "../lib/transcription/configStore";
import {
  buildPlatformSetupGuidance,
  buildRuntimeCandidates,
  getHotScriptConfigDir,
  getHotScriptDataDir,
  getManagedWhisperVenvDir,
  getTranscriptionConfigPath,
  getTranscriptionScriptsDir,
  type PlatformEnv,
} from "../lib/transcription/paths";
import {
  resolveLocalTranscriptionRuntime,
  type CandidateProber,
} from "../lib/transcription/runtimeResolver";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function makeMockEnv(
  platform: NodeJS.Platform,
  overrides: Partial<PlatformEnv> & { existingPaths?: string[]; dirMap?: Record<string, string[]> }
): PlatformEnv {
  const existing = new Set(
    (overrides.existingPaths ?? []).map((p) => (platform === "win32" ? p.toLowerCase() : p))
  );
  const dirMap = overrides.dirMap ?? {};
  return {
    platform,
    arch: overrides.arch ?? (platform === "darwin" ? "arm64" : "x64"),
    homeDir:
      overrides.homeDir ??
      (platform === "win32"
        ? "C:\\Users\\Alice"
        : platform === "darwin"
          ? "/Users/alice"
          : "/home/alice"),
    cwd:
      overrides.cwd ??
      (platform === "win32" ? "D:\\Projects\\HotScripts" : "/workspace/HotScripts"),
    env: overrides.env ?? {},
    existsSync: (p) => existing.has(platform === "win32" ? p.toLowerCase() : p),
    readDir: (d) => dirMap[d] ?? [],
  };
}

// 1. macOS path resolution — ZERO Windows paths or LOCALAPPDATA dependency
{
  const macEnv = makeMockEnv("darwin", {
    env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin" },
  });
  assert(
    getHotScriptDataDir(macEnv) === "/Users/alice/Library/Application Support/HotScript",
    "macOS data dir uses ~/Library/Application Support/HotScript"
  );
  assert(
    getManagedWhisperVenvDir(macEnv) ===
      "/Users/alice/Library/Application Support/HotScript/whisperx/.venv",
    "macOS managed venv dir"
  );
  const candidates = buildRuntimeCandidates(macEnv);
  assert(
    candidates.every(
      (c) =>
        !c.path.includes("LOCALAPPDATA") &&
        !c.path.includes("AI-Resolve-Editing") &&
        !c.path.endsWith(".exe") &&
        !c.path.includes("\\Scripts\\")
    ),
    "macOS candidates must never reference Windows paths, LOCALAPPDATA, or .exe"
  );
  assert(
    candidates.some(
      (c) =>
        c.path === "/Users/alice/Library/Application Support/HotScript/whisperx/.venv/bin/python3"
    ),
    "macOS checks managed app-data venv python3"
  );
  assert(
    candidates.some((c) => c.path === "/opt/homebrew/bin/whisper-cli"),
    "macOS checks Homebrew whisper-cli"
  );

  const guidance = buildPlatformSetupGuidance(macEnv);
  assert(
    !guidance.summary.includes("LOCALAPPDATA") &&
      !guidance.setupSteps.join(" ").includes("LOCALAPPDATA") &&
      !guidance.setupSteps.join(" ").includes("python.exe"),
    "macOS guidance must never mention LOCALAPPDATA or python.exe"
  );
}

// 2. Linux path resolution (XDG directories, no Windows paths)
{
  const linuxEnv = makeMockEnv("linux", {
    env: {
      XDG_CONFIG_HOME: "/home/alice/.xdg-config",
      XDG_DATA_HOME: "/home/alice/.xdg-data",
      PATH: "/usr/local/bin:/usr/bin",
    },
  });
  assert(
    getHotScriptConfigDir(linuxEnv) === "/home/alice/.xdg-config/hotscript",
    "Linux respects XDG_CONFIG_HOME"
  );
  assert(
    getHotScriptDataDir(linuxEnv) === "/home/alice/.xdg-data/hotscript",
    "Linux respects XDG_DATA_HOME"
  );
  const candidates = buildRuntimeCandidates(linuxEnv);
  assert(
    candidates.some((c) => c.path === "/home/alice/.xdg-data/hotscript/whisperx/.venv/bin/python3"),
    "Linux checks XDG_DATA_HOME managed venv"
  );
  assert(
    candidates.every((c) => !c.path.includes("AI-Resolve-Editing") && !c.path.endsWith(".exe")),
    "Linux candidates contain no Windows paths"
  );
}

// 3. Windows path resolution — supports HotScript managed dir, legacy AI-Resolve-Editing, and missing LOCALAPPDATA fallback
{
  const winEnv = makeMockEnv("win32", {
    env: {
      LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
      APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
    },
  });
  assert(
    getHotScriptConfigDir(winEnv) === "C:\\Users\\Alice\\AppData\\Roaming\\HotScript",
    "Windows config dir uses APPDATA"
  );
  const candidates = buildRuntimeCandidates(winEnv);
  assert(
    candidates.some(
      (c) =>
        c.path ===
        "C:\\Users\\Alice\\AppData\\Local\\HotScript\\whisperx\\.venv\\Scripts\\python.exe"
    ),
    "Windows checks HotScript managed venv"
  );
  assert(
    candidates.some(
      (c) =>
        c.path ===
        "C:\\Users\\Alice\\AppData\\Local\\AI-Resolve-Editing\\whisperx\\.venv\\Scripts\\python.exe"
    ),
    "Windows preserves backwards-compatible legacy AI-Resolve-Editing venv"
  );

  // Missing LOCALAPPDATA on Windows must fall back gracefully instead of throwing
  const winNoEnv = makeMockEnv("win32", { env: {} });
  assert(
    getHotScriptDataDir(winNoEnv) === "C:\\Users\\Alice\\AppData\\Local\\HotScript",
    "Windows without LOCALAPPDATA falls back to homedir\\AppData\\Local"
  );
}

// 4. Runtime resolver priority & engine fallback (macOS Apple Silicon)
{
  const macVenvPy = "/Users/alice/Library/Application Support/HotScript/whisperx/.venv/bin/python3";
  const brewWhisperCli = "/opt/homebrew/bin/whisper-cli";
  const ggmlModel = "/Users/alice/.cache/whisper/ggml-large-v3.bin";

  const macEnv = makeMockEnv("darwin", {
    existingPaths: [macVenvPy, brewWhisperCli, ggmlModel],
    dirMap: { "/Users/alice/.cache/whisper": ["ggml-large-v3.bin"] },
  });

  const proberFasterOnly: CandidateProber = {
    probePython(exe) {
      if (exe === macVenvPy) {
        return {
          ok: true,
          version: "3.12.16",
          packages: {
            whisperx: false,
            fasterWhisper: true,
            torch: false,
            ctranslate2: true,
            cuda: false,
            mps: false,
          },
        };
      }
      return { ok: false, reason: "not found" };
    },
    probeWhisperCpp(exe) {
      return exe === brewWhisperCli ? { ok: true, version: "whisper.cpp" } : { ok: false };
    },
  };

  const diagAuto = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: {},
    prober: proberFasterOnly,
    refresh: true,
  });
  assert(diagAuto.ready, "macOS faster-whisper + whisper-cli detected as ready");
  assert(
    diagAuto.activeEngine === "faster-whisper",
    `expected faster-whisper over whisper-cpp in auto mode, got ${diagAuto.activeEngine}`
  );
  assert(
    diagAuto.availableEngines.some((e) => e.engine === "whisper-cpp"),
    "whisper-cpp also listed as available"
  );
  assert(
    diagAuto.computeDevice.includes("Apple Silicon"),
    `expected Apple Silicon device label, got ${diagAuto.computeDevice}`
  );

  assert(
    diagAuto.computeDevice.includes("GPU"),
    `faster-whisper on Apple Silicon runs on the GPU, got ${diagAuto.computeDevice}`
  );

  // A full WhisperX install on Apple Silicon still picks faster-whisper in auto
  // mode: only faster-whisper decodes on the Apple GPU.
  const proberWhisperX: CandidateProber = {
    probePython(exe) {
      if (exe !== macVenvPy) return { ok: false, reason: "not found" };
      return {
        ok: true,
        version: "3.12.16",
        packages: {
          whisperx: true,
          fasterWhisper: true,
          torch: true,
          ctranslate2: true,
          cuda: false,
          mps: true,
        },
      };
    },
    probeWhisperCpp: proberFasterOnly.probeWhisperCpp,
  };
  const diagWx = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: {},
    prober: proberWhisperX,
    refresh: true,
  });
  assert(
    diagWx.activeEngine === "faster-whisper",
    `Apple Silicon auto mode prefers faster-whisper over WhisperX, got ${diagWx.activeEngine}`
  );
  const diagWxExplicit = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: { preferredEngine: "whisperx" },
    prober: proberWhisperX,
    refresh: true,
  });
  assert(
    diagWxExplicit.activeEngine === "whisperx",
    `an explicit WhisperX choice is kept, got ${diagWxExplicit.activeEngine}`
  );
  // Explicit user preference switches to whisper-cpp
  const diagCpp = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: { preferredEngine: "whisper-cpp" },
    prober: proberFasterOnly,
    refresh: true,
  });
  assert(
    diagCpp.activeEngine === "whisper-cpp" && diagCpp.activeModelPath === ggmlModel,
    "preferredEngine=whisper-cpp selects whisper-cli + ggml model"
  );

  // Missing runtime on macOS returns structured NO_LOCAL_RUNTIME + browser fallback + no LOCALAPPDATA
  const macEmpty = makeMockEnv("darwin", { existingPaths: [] });
  const diagMissing = resolveLocalTranscriptionRuntime({
    pEnv: macEmpty,
    config: {},
    prober: proberFasterOnly,
    refresh: true,
  });
  assert(!diagMissing.ready, "empty macOS env reports ready=false");
  assert(diagMissing.errorCode === "NO_LOCAL_RUNTIME", "reports NO_LOCAL_RUNTIME");
  assert(diagMissing.fallbackAvailable === "browser-wasm", "reports browser fallback");
  assert(
    !String(diagMissing.errorMessage).includes("LOCALAPPDATA"),
    "macOS error message never mentions LOCALAPPDATA"
  );
}

// 5. whisper.cpp JSON -> HotScript Hinglish word pipeline conversion
{
  const converted = convertWhisperCppJson({
    result: { language: "hi" },
    transcription: [
      {
        offsets: { from: 0, to: 1800 },
        text: " आज AI workflow test करते हैं",
        tokens: [
          { text: "[_BEG_]", offsets: { from: 0, to: 0 } },
          { text: " आज", offsets: { from: 100, to: 400 }, p: 0.95 },
          { text: " ai", offsets: { from: 420, to: 700 }, p: 0.92 },
          { text: " work", offsets: { from: 720, to: 900 }, p: 0.91 },
          { text: "flow", offsets: { from: 900, to: 1150 }, p: 0.94 },
          { text: " करते", offsets: { from: 1200, to: 1500 }, p: 0.93 },
          { text: " हैं", offsets: { from: 1520, to: 1780 }, p: 0.96 },
          { text: "[_EOT_]", offsets: { from: 1800, to: 1800 } },
        ],
      },
    ],
  });
  const built = buildWordsFromWhisperX(converted, "hinglish");
  assert(built.words.length === 5, `expected 5 words, got ${built.words.length}`);
  assert(built.words[0].text === "आज", "preserves Devanagari word");
  assert(built.words[1].text === "AI", "normalizes acronym AI");
  assert(built.words[2].text === "workflow", "joins subword tokens into workflow");
  assert(
    built.words[2].start >= 0.7 && built.words[2].end >= 1.1,
    "preserves joined word timestamps"
  );
}

// 6. Persistent config store round-trip
{
  const tempHome = mkdtempSync(path.join(tmpdir(), "hotscript-tr-cfg-"));
  try {
    const hostEnv: PlatformEnv = {
      platform: process.platform,
      arch: process.arch,
      homeDir: tempHome,
      cwd: process.cwd(),
      env: {
        XDG_CONFIG_HOME: path.join(tempHome, "xdg-cfg"),
        APPDATA: path.join(tempHome, "appdata"),
      },
    };
    const cfgPath = getTranscriptionConfigPath(hostEnv);
    assert(cfgPath.startsWith(tempHome), "config path lives under mocked homeDir");

    const saved = saveTranscriptionConfig(
      {
        customPythonPath: "/custom/venv/bin/python3",
        preferredEngine: "faster-whisper",
        preferredModel: "medium",
        preferredDevice: "cpu",
      },
      hostEnv
    );
    assert(saved.customPythonPath === "/custom/venv/bin/python3", "saved custom python");
    const loaded = loadTranscriptionConfig(hostEnv);
    assert(
      loaded.preferredEngine === "faster-whisper" && loaded.preferredModel === "medium",
      "loaded persisted config accurately"
    );

    const cleared = saveTranscriptionConfig({ customPythonPath: undefined }, hostEnv);
    assert(cleared.customPythonPath === undefined, "clearing field removes it");
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
}

// 7. PyAV compatibility detection & auto-repair eligibility
{
  const macVenvPy = "/Users/alice/Library/Application Support/HotScript/whisperx/.venv/bin/python3";
  const macEnv = makeMockEnv("darwin", {
    existingPaths: [macVenvPy],
  });

  const proberBadAv: CandidateProber = {
    probePython() {
      return {
        ok: true,
        version: "3.12.16",
        packages: {
          whisperx: false,
          fasterWhisper: true,
          fasterWhisperVersion: "1.2.1",
          avVersion: "19.0.2",
          avMetadataErrorsSupported: false,
          torch: false,
          ctranslate2: true,
          cuda: false,
          mps: false,
        },
      };
    },
    probeWhisperCpp() {
      return { ok: false };
    },
  };

  const badDiag = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: {},
    prober: proberBadAv,
    refresh: true,
  });
  assert(!badDiag.ready, "incompatible PyAV 19.x must mark managed env not ready");
  const badCand = badDiag.checkedCandidates.find((c) => c.path === macVenvPy);
  assert(
    badCand?.incompatibleReason === "pyav-metadata-errors" && badCand.canAutoRepair === true,
    "marks pyav-metadata-errors incompatibility as auto-repairable for app-data venv"
  );

  const proberGoodAv: CandidateProber = {
    probePython() {
      return {
        ok: true,
        version: "3.12.16",
        packages: {
          whisperx: false,
          fasterWhisper: true,
          fasterWhisperVersion: "1.2.1",
          avVersion: "18.1.0",
          avMetadataErrorsSupported: true,
          torch: false,
          ctranslate2: true,
          cuda: false,
          mps: false,
        },
      };
    },
    probeWhisperCpp() {
      return { ok: false };
    },
  };

  const goodDiag = resolveLocalTranscriptionRuntime({
    pEnv: macEnv,
    config: {},
    prober: proberGoodAv,
    refresh: true,
  });
  assert(
    goodDiag.ready && goodDiag.activeEngine === "faster-whisper",
    "compatible PyAV 18.1.0 marks managed env ready"
  );
}

// 8. Requirements pin & setup script guards
{
  const reqTxt = readFileSync(
    path.join(process.cwd(), "scripts", "requirements-transcription.txt"),
    "utf8"
  );
  assert(reqTxt.includes("av==18.1.0"), "requirements pin av==18.1.0");
  assert(reqTxt.includes("faster-whisper>=1.2.1"), "requirements pin faster-whisper>=1.2.1");

  const setupSrc = readFileSync(
    path.join(process.cwd(), "scripts", "setup-transcription.mjs"),
    "utf8"
  );
  assert(
    setupSrc.includes("requirements-transcription.txt") &&
      setupSrc.includes("metadata_errors='ignore'"),
    "setup script installs pinned requirements and tests av.open(metadata_errors='ignore')"
  );
}

// 9. Progress mapping & monotonic interpolation (never falsely shows 100% prematurely)
{
  assert(mapExtractionStageProgress(true) < 0.15, "extraction progress stays early");
  assert(mapBackendTranscriptionProgress(0) === 0.15, "transcription starts at 15%");
  assert(
    mapBackendTranscriptionProgress(1) < 1,
    "backend 1.0 still reserves 100% strictly for completion"
  );
  assert(
    formatTranscriptionPercent(0.999, false) === 99,
    "busy percentage never displays 100% prematurely"
  );
  assert(formatTranscriptionPercent(0.95, true) === 100, "completed percentage displays 100%");
  let cur = 0.15;
  for (let i = 0; i < 40; i++) {
    const next = nextInterpolatedProgress(cur, 0.99);
    assert(next >= cur && next <= 0.99, "interpolated progress is monotonic and <= 99%");
    cur = next;
  }
  assert(
    nextInterpolatedProgress(0.32, 0.32) === 0.32,
    "nextInterpolatedProgress must never fake forward creep ahead of real target (no 92% stall)"
  );
  assert(
    nextInterpolatedProgress(0.92, 0.98) > 0.92,
    "progress above 92% continues advancing cleanly when target advances"
  );
}

// 10. Stage-level diagnostics tracker
{
  const entries: StageDiagnosticEntry[] = [];
  const tracker = createStageTracker((entry) => entries.push(entry));
  tracker.start("audio_preparation");
  const okEntry = tracker.end("audio_preparation", "ok", { detail: "bytes=1024" });
  tracker.start("speech_recognition");
  const errEntry = tracker.end("speech_recognition", "error", {
    error: new Error("timeout"),
  });
  assert(
    entries.length === 2 &&
      okEntry.status === "ok" &&
      okEntry.detail === "bytes=1024" &&
      okEntry.durationMs >= 0 &&
      errEntry.status === "error" &&
      errEntry.error === "timeout",
    "stage tracker records timestamps, duration, status, detail, and error"
  );

  const errId = createErrorId();
  assert(/^HS-\d{8}-[0-9A-F]{6}$/.test(errId), `unexpected errorId format: ${errId}`);
  const sanitized = sanitizeDiagnosticText(
    "Failed at /Users/alice/Videos/secret.mov and /var/folders/xx/audio.wav"
  );
  assert(
    !sanitized.includes("alice") && !sanitized.includes("/var/folders/"),
    `diagnostic sanitizer leaked private path: ${sanitized}`
  );
  const pyErr = new PythonTranscriptionProcessError("boom", 137, "stderr tail");
  assert(pyErr.exitCode === 137, "PythonTranscriptionProcessError preserves exit code");
  const formatted = formatDiagnosticsReportText({
    errorId: errId,
    timestamp: "2026-12-06T20:40:00.000Z",
    failedStage: "speech_recognition",
    lastSuccessfulStage: "audio_preparation",
    message: "Process exited unexpectedly",
    httpStatus: 500,
    pythonExitCode: 137,
    engine: "faster-whisper",
    dependencies: { python: "3.12.16", fasterWhisper: "1.2.1", pyav: "18.1.0" },
    diagnosticLogPath: "/Users/alice/Library/Caches/HotScript/logs/transcription-diagnostics.log",
  });
  assert(
    formatted.includes(`Error ID: ${errId}`) &&
      formatted.includes("Failed Stage: speech_recognition") &&
      formatted.includes("Python Exit Code: 137") &&
      formatted.includes("PyAV 18.1.0") &&
      !formatted.includes("/Users/alice"),
    "formatted diagnostics report contains required fields without personal home path"
  );
}

// 11. Simplified consumer-facing progress & error UI guard
{
  const panelSrc = readFileSync(
    path.join(process.cwd(), "components", "TranscriptPanel.tsx"),
    "utf8"
  );
  assert(
    USER_TRANSCRIBING_VIDEO === "Transcribing your video" &&
      USER_TRANSCRIBING_AUDIO === "Transcribing your audio" &&
      USER_TRANSCRIPTION_FAILED_TITLE === "Transcription couldn't be completed." &&
      USER_TRANSCRIPTION_FAILED_BODY.includes("Please try again"),
    "friendly user copy constants match specification"
  );
  assert(
    !panelSrc.includes("WhisperX Large-v3") &&
      !panelSrc.includes("HOTSCRIPT_PROGRESS") &&
      !panelSrc.includes("Faster-Whisper"),
    "TranscriptPanel must not expose internal model/engine names to users"
  );
}

// Scripts folder: source checkout vs packaged Electron app (resources/transcription)
{
  const macDev = makeMockEnv("darwin", {});
  assert(
    getTranscriptionScriptsDir(macDev) === "/workspace/HotScripts/scripts",
    "source checkout resolves scripts from <cwd>/scripts"
  );
  const winDev = makeMockEnv("win32", {});
  assert(
    getTranscriptionScriptsDir(winDev) === "D:\\Projects\\HotScripts\\scripts",
    "Windows source checkout uses backslash scripts path"
  );
  const packaged: PlatformEnv = {
    ...makeMockEnv("darwin", { cwd: "/" }),
    scriptsDir: "/Applications/HotScript.app/Contents/Resources/transcription",
  };
  assert(
    getTranscriptionScriptsDir(packaged) ===
      "/Applications/HotScript.app/Contents/Resources/transcription",
    "packaged app resolves scripts from resources/transcription, not cwd"
  );
  const pkg = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as {
    build: { extraResources: { from: string; to: string; filter?: string[] }[] };
  };
  const shipped = pkg.build.extraResources.find((r) => r.to === "transcription");
  assert(
    shipped?.from === "scripts" &&
      ["whisperx_transcribe.py", "requirements-transcription.txt", "setup-transcription.mjs"].every(
        (name) => shipped.filter?.includes(name)
      ),
    "package.json ships the runner, setup script and requirements to resources/transcription"
  );
  const mainSrc = readFileSync(path.join(process.cwd(), "electron", "main.ts"), "utf8");
  assert(
    mainSrc.includes('join(process.resourcesPath, "transcription")') &&
      mainSrc.includes("HOTSCRIPT_SCRIPTS_DIR"),
    "electron/main.ts points HOTSCRIPT_SCRIPTS_DIR at the shipped scripts"
  );
  const serviceSrc = readFileSync(
    path.join(process.cwd(), "lib", "transcription", "service.ts"),
    "utf8"
  );
  assert(
    serviceSrc.includes("ELECTRON_RUN_AS_NODE"),
    "repair runs the setup script with Electron in Node mode, not as a second app window"
  );
}

// Live preview: the runner's progress lines carry finished segments.
{
  const line = (obj: unknown) => `HOTSCRIPT_PROGRESS:${JSON.stringify(obj)}`;
  assert(
    parseRunnerProgressLine("some python warning", "hinglish") === null,
    "non-progress lines are ignored"
  );
  assert(
    parseRunnerProgressLine("HOTSCRIPT_PROGRESS:{oops", "hinglish") === null,
    "malformed lines are ignored"
  );

  const plain = parseRunnerProgressLine(
    line({ stage: "transcribe", message: "x", value: 0.5 }),
    "hinglish"
  );
  assert(
    plain && plain.value === 0.5 && !plain.previewWords && !plain.previewReset,
    "plain progress has no preview"
  );

  const seg = parseRunnerProgressLine(
    line({
      stage: "transcribe",
      message: "x",
      value: 0.4,
      segment: {
        start: 1,
        end: 2.5,
        text: "नमस्ते दोस्तों",
        words: [
          { word: "नमस्ते", start: 1, end: 1.6, score: 0.9 },
          { word: "दोस्तों", start: 1.6, end: 2.5, score: 0.8 },
        ],
      },
    }),
    "hinglish"
  );
  assert(seg?.previewWords?.length === 2, "a segment becomes two preview words");
  assert(
    seg.previewWords[0].text === "नमस्ते" &&
      seg.previewWords[1].start === 1.6 &&
      seg.previewWords[1].end === 2.5,
    "preview words keep text and timings"
  );
  const final = buildWordsFromWhisperX(
    {
      segments: [
        {
          start: 1,
          end: 2.5,
          text: "नमस्ते दोस्तों",
          words: [
            { word: "नमस्ते", start: 1, end: 1.6 },
            { word: "दोस्तों", start: 1.6, end: 2.5 },
          ],
        },
      ],
    },
    "hinglish"
  ).words;
  assert(
    final.map((w) => w.text).join(" ") === seg.previewWords.map((w) => w.text).join(" "),
    "preview text matches the final conversion of the same segment"
  );

  const bad = parseRunnerProgressLine(
    line({ stage: "transcribe", message: "x", segment: { words: "nope" } }),
    "hinglish"
  );
  assert(bad && !bad.previewWords, "a malformed segment drops only the preview");

  const reset = parseRunnerProgressLine(
    line({ stage: "loading", message: "retry", reset_segments: true }),
    "hinglish"
  );
  assert(reset?.previewReset === true, "reset_segments becomes previewReset");

  const routeSrc = readFileSync(
    path.join(process.cwd(), "app", "api", "transcribe", "route.server.ts"),
    "utf8"
  );
  assert(
    routeSrc.includes("previewWords: ev.previewWords") &&
      routeSrc.includes("previewReset: ev.previewReset"),
    "the HTTP stream forwards the live preview"
  );
}

console.log("ALL CROSS-PLATFORM TRANSCRIPTION RUNTIME TESTS PASSED");
