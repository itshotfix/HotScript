import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CandidateSource,
  PlatformSetupGuidance,
  TranscriptionConfig,
} from "./types";

/**
 * Injectable environment snapshot so path resolution and platform discovery
 * can be unit-tested deterministically across darwin, win32, and linux.
 */
export interface PlatformEnv {
  platform: NodeJS.Platform;
  arch: string;
  homeDir: string;
  cwd: string;
  /**
   * Folder holding `whisperx_transcribe.py`, `setup-transcription.mjs` and
   * `requirements-transcription.txt`. `<cwd>/scripts` in a source checkout;
   * the packaged Electron app ships them under `resources/transcription` and
   * points `HOTSCRIPT_SCRIPTS_DIR` there (see electron/main.ts).
   */
  scriptsDir?: string;
  env: Record<string, string | undefined>;
  existsSync?: (p: string) => boolean;
  isExecutable?: (p: string) => boolean;
  readDir?: (p: string) => string[];
}

export interface CandidateSpec {
  path: string;
  kind: "python" | "whisper-cpp";
  source: CandidateSource;
}

export function createHostPlatformEnv(
  overrides?: Partial<PlatformEnv>
): PlatformEnv {
  return {
    platform: process.platform,
    arch: process.arch,
    homeDir: os.homedir(),
    cwd: process.cwd(),
    scriptsDir: process.env.HOTSCRIPT_SCRIPTS_DIR?.trim() || undefined,
    env: process.env,
    existsSync,
    isExecutable: (p: string) => {
      try {
        accessSync(
          p,
          process.platform === "win32" ? constants.F_OK : constants.X_OK
        );
        return true;
      } catch {
        return false;
      }
    },
    readDir: (p: string) => {
      try {
        return readdirSync(p);
      } catch {
        return [];
      }
    },
    ...overrides,
  };
}

/** Where the transcription runner and setup scripts live for this environment. */
export function getTranscriptionScriptsDir(pEnv: PlatformEnv): string {
  return pEnv.scriptsDir || pathApi(pEnv.platform).join(pEnv.cwd, "scripts");
}

function pathApi(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

export function formatOsLabel(platform: NodeJS.Platform, arch: string): string {
  if (platform === "darwin") {
    return arch === "arm64" ? "macOS (Apple Silicon)" : `macOS (${arch})`;
  }
  if (platform === "win32") {
    return `Windows (${arch})`;
  }
  return `Linux (${arch})`;
}

/** Per-OS writable app-data root for HotScript managed runtimes and models. */
export function getHotScriptDataDir(pEnv: PlatformEnv): string {
  const p = pathApi(pEnv.platform);
  if (pEnv.platform === "darwin") {
    return p.join(pEnv.homeDir, "Library", "Application Support", "HotScript");
  }
  if (pEnv.platform === "win32") {
    const localAppData =
      pEnv.env.LOCALAPPDATA?.trim() ||
      p.join(pEnv.homeDir, "AppData", "Local");
    return p.join(localAppData, "HotScript");
  }
  const xdgData =
    pEnv.env.XDG_DATA_HOME?.trim() || p.join(pEnv.homeDir, ".local", "share");
  return p.join(xdgData, "hotscript");
}

/** Per-OS writable configuration directory for user runtime preferences. */
export function getHotScriptConfigDir(pEnv: PlatformEnv): string {
  const p = pathApi(pEnv.platform);
  if (pEnv.platform === "darwin") {
    return p.join(pEnv.homeDir, "Library", "Application Support", "HotScript");
  }
  if (pEnv.platform === "win32") {
    const appData =
      pEnv.env.APPDATA?.trim() ||
      pEnv.env.LOCALAPPDATA?.trim() ||
      p.join(pEnv.homeDir, "AppData", "Roaming");
    return p.join(appData, "HotScript");
  }
  const xdgConfig =
    pEnv.env.XDG_CONFIG_HOME?.trim() || p.join(pEnv.homeDir, ".config");
  return p.join(xdgConfig, "hotscript");
}

/** Per-OS cache directory for downloaded models and temporary runtime state. */
export function getHotScriptCacheDir(pEnv: PlatformEnv): string {
  const p = pathApi(pEnv.platform);
  if (pEnv.platform === "darwin") {
    return p.join(pEnv.homeDir, "Library", "Caches", "HotScript");
  }
  if (pEnv.platform === "win32") {
    const localAppData =
      pEnv.env.LOCALAPPDATA?.trim() ||
      p.join(pEnv.homeDir, "AppData", "Local");
    return p.join(localAppData, "HotScript", "Cache");
  }
  const xdgCache =
    pEnv.env.XDG_CACHE_HOME?.trim() || p.join(pEnv.homeDir, ".cache");
  return p.join(xdgCache, "hotscript");
}

export function getTranscriptionConfigPath(pEnv: PlatformEnv): string {
  return pathApi(pEnv.platform).join(
    getHotScriptConfigDir(pEnv),
    "transcription-config.json"
  );
}

/** Canonical managed virtualenv location for the current OS. */
export function getManagedWhisperVenvDir(pEnv: PlatformEnv): string {
  return pathApi(pEnv.platform).join(
    getHotScriptDataDir(pEnv),
    "whisperx",
    ".venv"
  );
}

/** Return the expected Python interpreter path(s) inside a virtualenv directory. */
export function venvPythonCandidates(
  venvDir: string,
  platform: NodeJS.Platform
): string[] {
  const p = pathApi(platform);
  if (platform === "win32") {
    return [p.join(venvDir, "Scripts", "python.exe")];
  }
  return [p.join(venvDir, "bin", "python3"), p.join(venvDir, "bin", "python")];
}

/** Split PATH safely using the target OS delimiter. */
function splitPathEnv(pEnv: PlatformEnv): string[] {
  const raw = pEnv.env.PATH || pEnv.env.Path || "";
  const sep = pEnv.platform === "win32" ? ";" : ":";
  return raw
    .split(sep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/**
 * Build the ordered, deduplicated list of candidate Python and whisper.cpp
 * executables to inspect for the current OS.
 *
 * Strictly platform-aware: Windows-specific `%LOCALAPPDATA%` and `.exe` paths
 * are ONLY emitted when `platform === "win32"`.
 */
export function buildRuntimeCandidates(
  pEnv: PlatformEnv,
  config: TranscriptionConfig = {}
): CandidateSpec[] {
  const p = pathApi(pEnv.platform);
  const out: CandidateSpec[] = [];
  const seen = new Set<string>();

  const push = (
    rawPath: string | undefined,
    kind: "python" | "whisper-cpp",
    source: CandidateSource
  ) => {
    const trimmed = rawPath?.trim();
    if (!trimmed) return;
    const normalized = p.normalize(trimmed);
    const key = `${kind}:${
      pEnv.platform === "win32" ? normalized.toLowerCase() : normalized
    }`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: normalized, kind, source });
  };

  // 1. Persistent user-configured paths (Settings UI)
  push(config.customPythonPath, "python", "config");
  push(config.customBinaryPath, "whisper-cpp", "config");

  // 2. Explicit environment variable overrides (all OSes)
  push(pEnv.env.HOTSCRIPT_PYTHON_PATH, "python", "env");
  push(pEnv.env.HOTSCRIPT_WHISPERX_PYTHON, "python", "env");
  push(pEnv.env.HOTSCRIPT_WHISPER_BIN, "whisper-cpp", "env");

  // 3. Project-local virtual environments
  for (const rel of [".venv", "venv", ".hotscript-venv"]) {
    const venvDir = p.join(pEnv.cwd, rel);
    for (const py of venvPythonCandidates(venvDir, pEnv.platform)) {
      push(py, "python", "project-venv");
    }
  }

  // 4. HotScript managed per-OS app-data virtualenv
  const managedVenv = getManagedWhisperVenvDir(pEnv);
  for (const py of venvPythonCandidates(managedVenv, pEnv.platform)) {
    push(py, "python", "app-data");
  }
  const altAppDataVenv = p.join(getHotScriptDataDir(pEnv), "venv");
  for (const py of venvPythonCandidates(altAppDataVenv, pEnv.platform)) {
    push(py, "python", "app-data");
  }

  // 5. Windows legacy AI-Resolve-Editing path (Windows ONLY — never checked on macOS/Linux)
  if (pEnv.platform === "win32") {
    const localAppData =
      pEnv.env.LOCALAPPDATA?.trim() ||
      p.join(pEnv.homeDir, "AppData", "Local");
    push(
      p.join(
        localAppData,
        "AI-Resolve-Editing",
        "whisperx",
        ".venv",
        "Scripts",
        "python.exe"
      ),
      "python",
      "windows-legacy"
    );
  }

  // 6. Active virtualenv / Conda environments
  if (pEnv.env.VIRTUAL_ENV?.trim()) {
    for (const py of venvPythonCandidates(
      pEnv.env.VIRTUAL_ENV.trim(),
      pEnv.platform
    )) {
      push(py, "python", "active-venv");
    }
  }
  if (pEnv.env.CONDA_PREFIX?.trim()) {
    const condaPy =
      pEnv.platform === "win32"
        ? p.join(pEnv.env.CONDA_PREFIX.trim(), "python.exe")
        : p.join(pEnv.env.CONDA_PREFIX.trim(), "bin", "python3");
    push(condaPy, "python", "conda");
  }

  // 7. OS-specific standard install locations
  if (pEnv.platform === "darwin") {
    // Homebrew (Apple Silicon & Intel), uv-managed pythons, pyenv, conda defaults
    push("/opt/homebrew/bin/python3", "python", "homebrew");
    push("/usr/local/bin/python3", "python", "homebrew");
    push(p.join(pEnv.homeDir, ".local", "bin", "python3.12"), "python", "system-path");
    push(p.join(pEnv.homeDir, ".local", "bin", "python3.11"), "python", "system-path");
    push(p.join(pEnv.homeDir, ".pyenv", "shims", "python3"), "python", "pyenv");
    push(p.join(pEnv.homeDir, "miniconda3", "bin", "python3"), "python", "conda");
    push(p.join(pEnv.homeDir, "anaconda3", "bin", "python3"), "python", "conda");
    push("/opt/homebrew/bin/whisper-cli", "whisper-cpp", "homebrew");
    push("/usr/local/bin/whisper-cli", "whisper-cpp", "homebrew");
  } else if (pEnv.platform === "linux") {
    push(p.join(pEnv.homeDir, ".local", "bin", "python3"), "python", "system-path");
    push(p.join(pEnv.homeDir, ".pyenv", "shims", "python3"), "python", "pyenv");
    push(p.join(pEnv.homeDir, "miniconda3", "bin", "python3"), "python", "conda");
    push("/usr/bin/python3", "python", "system-path");
    push("/usr/local/bin/python3", "python", "system-path");
    push("/usr/local/bin/whisper-cli", "whisper-cpp", "system-path");
    push("/usr/bin/whisper-cli", "whisper-cpp", "system-path");
  }

  // 8. System PATH lookup for python3 / python / whisper-cli
  const pathDirs = splitPathEnv(pEnv);
  const pyNames =
    pEnv.platform === "win32"
      ? ["python.exe", "python3.exe"]
      : ["python3", "python"];
  const cppNames =
    pEnv.platform === "win32"
      ? ["whisper-cli.exe", "whisper-cpp.exe"]
      : ["whisper-cli", "whisper-cpp"];

  for (const dir of pathDirs) {
    for (const name of pyNames) {
      const full = p.join(dir, name);
      if (pEnv.existsSync ? pEnv.existsSync(full) : existsSync(full)) {
        push(full, "python", "system-path");
      }
    }
    for (const name of cppNames) {
      const full = p.join(dir, name);
      if (pEnv.existsSync ? pEnv.existsSync(full) : existsSync(full)) {
        push(full, "whisper-cpp", "system-path");
      }
    }
  }

  return out;
}

/**
 * Locate a multilingual GGML model file for `whisper.cpp` (rejects English-only
 * `.en.bin` models when the user wants Hinglish/Hindi/multilingual transcription).
 */
export function findWhisperCppModelPath(
  pEnv: PlatformEnv,
  config: TranscriptionConfig = {}
): string | null {
  const p = pathApi(pEnv.platform);
  const checkExists = pEnv.existsSync ?? existsSync;
  const listDir = pEnv.readDir ?? ((d: string) => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  });

  const explicit = [
    config.customWhisperCppModelPath?.trim(),
    pEnv.env.HOTSCRIPT_WHISPER_CPP_MODEL?.trim(),
  ].filter((x): x is string => Boolean(x));

  for (const candidate of explicit) {
    if (checkExists(candidate)) return candidate;
  }

  const dirs = [
    p.join(getHotScriptDataDir(pEnv), "models"),
    p.join(getHotScriptCacheDir(pEnv), "models"),
    p.join(pEnv.homeDir, ".cache", "whisper"),
    ...(pEnv.platform === "darwin"
      ? [
          "/opt/homebrew/share/whisper.cpp",
          "/usr/local/share/whisper.cpp",
        ]
      : []),
  ];

  // Prefer higher-accuracy multilingual GGML models; skip tiny test stubs.
  const priority = [
    "ggml-large-v3-turbo.bin",
    "ggml-large-v3.bin",
    "ggml-medium.bin",
    "ggml-small.bin",
    "ggml-base.bin",
  ];

  for (const dir of dirs) {
    const entries = listDir(dir);
    if (entries.length === 0) continue;
    for (const preferred of priority) {
      if (entries.includes(preferred)) {
        const full = p.join(dir, preferred);
        if (checkExists(full)) return full;
      }
    }
    // Any other non-test, non-.en ggml-*.bin model file
    const other = entries.find(
      (f) =>
        /^ggml-.*\.bin$/i.test(f) &&
        !/\.en\.bin$/i.test(f) &&
        !/for-tests/i.test(f)
    );
    if (other) {
      const full = p.join(dir, other);
      if (checkExists(full)) return full;
    }
  }

  return null;
}

/**
 * Produce clear, OS-specific setup instructions — never leaking Windows paths
 * (`%LOCALAPPDATA%`, `python.exe`) to macOS or Linux users.
 */
export function buildPlatformSetupGuidance(
  pEnv: PlatformEnv
): PlatformSetupGuidance {
  const venvDir = getManagedWhisperVenvDir(pEnv);
  const pyExample = venvPythonCandidates(venvDir, pEnv.platform)[0];

  if (pEnv.platform === "darwin") {
    return {
      summary:
        "No local Python transcription runtime (WhisperX or faster-whisper) was found on this Mac. Run the one-command HotScript setup below, point Settings to an existing Python environment, or switch to Browser Whisper.",
      setupCommand: "npm run setup:transcription",
      setupSteps: [
        "Run `npm run setup:transcription` in the HotScript folder to create a managed Python 3.12 environment under `~/Library/Application Support/HotScript/whisperx/.venv`.",
        "Or point HotScript to an existing virtualenv with `faster-whisper` or `whisperx` in Settings → Local Transcription Runtime (or set `HOTSCRIPT_PYTHON_PATH`).",
        "Need zero setup right now? Click 'Switch to Browser Whisper' to transcribe directly in the browser via WebAssembly/WebGPU.",
      ],
      envVars: [
        `HOTSCRIPT_PYTHON_PATH="${pyExample}"`,
        "HOTSCRIPT_WHISPERX_MODEL=large-v3",
        "HOTSCRIPT_WHISPERX_DEVICE=auto",
      ],
    };
  }

  if (pEnv.platform === "win32") {
    return {
      summary:
        "No local Python transcription runtime (WhisperX or faster-whisper) was found on this Windows machine. Run `npm run setup:transcription`, configure a Python path in Settings, or switch to Browser Whisper.",
      setupCommand: "npm run setup:transcription",
      setupSteps: [
        "Run `npm run setup:transcription` in the HotScript folder to create a managed environment under `%LOCALAPPDATA%\\HotScript\\whisperx\\.venv`.",
        "Or set your existing WhisperX / faster-whisper `python.exe` path in Settings → Local Transcription Runtime (or set `HOTSCRIPT_PYTHON_PATH` / `HOTSCRIPT_WHISPERX_PYTHON`).",
        "You can also click 'Switch to Browser Whisper' to transcribe directly in the browser without Python.",
      ],
      envVars: [
        `HOTSCRIPT_PYTHON_PATH="${pyExample}"`,
        "HOTSCRIPT_WHISPERX_MODEL=large-v3",
        "HOTSCRIPT_WHISPERX_DEVICE=auto",
      ],
    };
  }

  return {
    summary:
      "No local Python transcription runtime (WhisperX or faster-whisper) was found on this Linux system. Run `npm run setup:transcription`, configure a Python path in Settings, or switch to Browser Whisper.",
    setupCommand: "npm run setup:transcription",
    setupSteps: [
      "Run `npm run setup:transcription` in the HotScript folder to create a managed virtualenv under `~/.local/share/hotscript/whisperx/.venv`.",
      "Or set an existing Python interpreter with `faster-whisper` or `whisperx` in Settings → Local Transcription Runtime (or export `HOTSCRIPT_PYTHON_PATH`).",
      "You can also click 'Switch to Browser Whisper' to transcribe directly in the browser.",
    ],
    envVars: [
      `HOTSCRIPT_PYTHON_PATH="${pyExample}"`,
      "HOTSCRIPT_WHISPERX_MODEL=large-v3",
      "HOTSCRIPT_WHISPERX_DEVICE=auto",
    ],
  };
}
