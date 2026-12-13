#!/usr/bin/env node
/**
 * Managed local voice engine for Regenerate Speech (Beta).
 *
 * Creates its own Python virtual environment, separate from the transcription
 * one (PyTorch is large and must not disturb faster-whisper's pins):
 *   - macOS:   ~/Library/Application Support/HotScript/voice/.venv
 *   - Windows: %LOCALAPPDATA%\HotScript\voice\.venv
 *   - Linux:   ~/.local/share/hotscript/voice/.venv
 *
 * Installs scripts/requirements-voice.txt (Chatterbox Multilingual, MIT) and
 * checks that scripts/voice_regenerate.py can start. The model weights (a few
 * GB) download on the first Regenerate, into the Hugging Face cache.
 *
 * Usage:
 *   npm run setup:voice              # create / update
 *   npm run setup:voice -- --recreate
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REQUIREMENTS_FILE = path.join(__dirname, "requirements-voice.txt");
const RUNNER = path.join(__dirname, "voice_regenerate.py");
const TAG = "[setup:voice]";
/** Chatterbox's pinned PyTorch has wheels for these. */
const PYTHON_VERSION = "3.11";

function getVoiceVenvDir() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "HotScript", "voice", ".venv");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return path.join(localAppData, "HotScript", "voice", ".venv");
  }
  const xdgData = process.env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  return path.join(xdgData, "hotscript", "voice", ".venv");
}

function venvPython(venvDir) {
  return process.platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");
}

function findCommand(candidates) {
  for (const cmd of candidates) {
    if (cmd.includes(path.sep) || cmd.includes("/")) {
      if (existsSync(cmd)) return cmd;
      continue;
    }
    const probe = spawnSync(cmd, ["--version"], { stdio: "ignore", shell: false });
    if (!probe.error && probe.status === 0) return cmd;
  }
  return null;
}

/** Same folder lib/voice/service.ts gives the runner (keeps the Chinese segmenter out of ~). */
function voiceCacheEnv() {
  const home = os.homedir();
  const base =
    process.platform === "darwin"
      ? path.join(home, "Library", "Caches", "HotScript")
      : process.platform === "win32"
        ? path.join(
            process.env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local"),
            "HotScript",
            "Cache"
          )
        : path.join(process.env.XDG_CACHE_HOME?.trim() || path.join(home, ".cache"), "hotscript");
  return {
    ...process.env,
    PKUSEG_HOME: path.join(base, "voice", "pkuseg"),
    PYTHONIOENCODING: "utf-8",
  };
}

function runOrFail(cmd, args, label) {
  console.log(`\n${TAG} ${label}`);
  console.log(`  $ ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, { stdio: "inherit", shell: false, env: voiceCacheEnv() });
  if (res.error || res.status !== 0) {
    throw new Error(`${label} failed (${res.error?.message ?? `exit code ${res.status}`})`);
  }
}

function main() {
  const recreate = process.argv.includes("--recreate");
  const venvDir = getVoiceVenvDir();
  const pyExe = venvPython(venvDir);
  for (const f of [REQUIREMENTS_FILE, RUNNER]) {
    if (!existsSync(f)) throw new Error(`Missing ${f}`);
  }
  console.log(`${TAG} Platform: ${process.platform} (${process.arch})`);
  console.log(`${TAG} Target venv: ${venvDir}`);
  mkdirSync(path.dirname(venvDir), { recursive: true });

  const home = os.homedir();
  // The desktop app ships its own uv (scripts/fetch-uv.mjs) and passes its path.
  const uv = findCommand([
    ...(process.env.HOTSCRIPT_UV_PATH?.trim() ? [process.env.HOTSCRIPT_UV_PATH.trim()] : []),
    path.join(home, ".local", "bin", process.platform === "win32" ? "uv.exe" : "uv"),
    "/opt/homebrew/bin/uv",
    "/usr/local/bin/uv",
    "uv",
  ]);

  if (!existsSync(pyExe) || recreate) {
    if (uv) {
      runOrFail(
        uv,
        ["venv", "--seed", ...(recreate ? ["--clear"] : []), "--python", PYTHON_VERSION, venvDir],
        `Creating Python ${PYTHON_VERSION} environment with uv`
      );
    } else {
      const base = findCommand(
        process.platform === "win32"
          ? ["py", "python3.11", "python"]
          : ["/opt/homebrew/bin/python3.11", "/usr/local/bin/python3.11", "python3.11"]
      );
      if (!base) {
        throw new Error(
          `Python ${PYTHON_VERSION} (or uv) was not found. Install uv (https://docs.astral.sh/uv/) or Python ${PYTHON_VERSION}, then try again.`
        );
      }
      runOrFail(
        base,
        ["-m", "venv", ...(recreate ? ["--clear"] : []), venvDir],
        `Creating environment with ${base}`
      );
    }
  }

  runOrFail(pyExe, ["-m", "pip", "install", "--upgrade", "pip"], "Updating pip");
  runOrFail(
    pyExe,
    ["-m", "pip", "install", "-r", REQUIREMENTS_FILE],
    "Installing the voice engine (PyTorch + Chatterbox, a few GB)"
  );
  runOrFail(pyExe, [RUNNER, "--check"], "Checking the voice engine starts");
  if (!process.argv.includes("--skip-download")) {
    // ≈3 GB from Hugging Face; the runner retries and resumes partial files.
    runOrFail(pyExe, [RUNNER, "--download"], "Downloading the voice model (about 3 GB, once)");
  }
  console.log(`\n${TAG} Ready. HotScript will use:\n  ${pyExe}`);
}

try {
  main();
} catch (err) {
  console.error(`\n${TAG} ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
