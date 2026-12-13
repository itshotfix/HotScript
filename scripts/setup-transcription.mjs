#!/usr/bin/env node
/**
 * Cross-platform managed local transcription runtime setup for HotScript.
 *
 * Creates an isolated Python virtual environment in the standard OS app-data
 * directory without modifying system Python:
 *   - macOS:   ~/Library/Application Support/HotScript/whisperx/.venv
 *   - Windows: %LOCALAPPDATA%\HotScript\whisperx\.venv
 *   - Linux:   ~/.local/share/hotscript/whisperx/.venv
 *
 * Always installs via the managed environment's own Python (`-m pip`) using
 * `scripts/requirements-transcription.txt` (`faster-whisper>=1.2.1`, `av==18.1.0`).
 *
 * Usage:
 *   npm run setup:transcription                 # installs faster-whisper + av==18.1.0
 *   npm run setup:transcription -- --whisperx   # installs full whisperx + alignment models + av==18.1.0
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REQUIREMENTS_FILE = path.join(__dirname, "requirements-transcription.txt");

function getManagedVenvDir() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "HotScript", "whisperx", ".venv");
  }
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return path.join(localAppData, "HotScript", "whisperx", ".venv");
  }
  const xdgData =
    process.env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  return path.join(xdgData, "hotscript", "whisperx", ".venv");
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
    const probe = spawnSync(cmd, ["--version"], {
      stdio: "ignore",
      shell: false,
    });
    if (!probe.error && probe.status === 0) return cmd;
  }
  return null;
}

function runOrFail(cmd, args, label) {
  console.log(`\n[setup:transcription] ${label}`);
  console.log(`  $ ${cmd} ${args.join(" ")}`);
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `${label} failed (${res.error?.message ?? `exit code ${res.status}`})`
    );
  }
}

function ensureVenvPip(pyExe) {
  const probe = spawnSync(pyExe, ["-m", "pip", "--version"], {
    stdio: "ignore",
    shell: false,
  });
  if (!probe.error && probe.status === 0) return;
  runOrFail(pyExe, ["-m", "ensurepip", "--upgrade"], "Seeding pip inside managed venv");
}

function main() {
  const args = new Set(process.argv.slice(2));
  const installFullWhisperX = args.has("--whisperx");
  const recreate = args.has("--recreate");
  const venvDir = getManagedVenvDir();
  const pyExe = venvPython(venvDir);

  if (!existsSync(REQUIREMENTS_FILE)) {
    throw new Error(`Missing requirements file at ${REQUIREMENTS_FILE}`);
  }

  console.log(`[setup:transcription] Platform: ${process.platform} (${process.arch})`);
  console.log(`[setup:transcription] Target venv: ${venvDir}`);
  console.log(
    `[setup:transcription] Mode: ${
      installFullWhisperX
        ? "whisperx + faster-whisper>=1.2.1 + av==18.1.0"
        : "faster-whisper>=1.2.1 + av==18.1.0"
    }`
  );

  mkdirSync(path.dirname(venvDir), { recursive: true });

  const home = os.homedir();
  // The desktop app ships its own uv (scripts/fetch-uv.mjs) and passes its path.
  const uvCmd = findCommand([
    ...(process.env.HOTSCRIPT_UV_PATH?.trim() ? [process.env.HOTSCRIPT_UV_PATH.trim()] : []),
    path.join(home, ".local", "bin", process.platform === "win32" ? "uv.exe" : "uv"),
    "/opt/homebrew/bin/uv",
    "/usr/local/bin/uv",
    "uv",
  ]);

  if (!existsSync(pyExe) || recreate) {
    if (uvCmd) {
      // Pin Python 3.12 via uv with --seed so pip is always present in the venv.
      runOrFail(
        uvCmd,
        ["venv", "--seed", ...(recreate ? ["--clear"] : []), "--python", "3.12", venvDir],
        "Creating Python 3.12 virtual environment with uv (--seed)"
      );
    } else {
      const basePython = findCommand(
        process.platform === "win32"
          ? ["py", "python3.12", "python3.11", "python"]
          : [
              path.join(home, ".local", "bin", "python3.12"),
              "/opt/homebrew/bin/python3.12",
              "/opt/homebrew/bin/python3.11",
              "python3.12",
              "python3.11",
              "python3",
            ]
      );
      if (!basePython) {
        throw new Error(
          "Python 3.11/3.12 (or uv) was not found on PATH. Install Python 3.12 or uv, then re-run `npm run setup:transcription`."
        );
      }
      runOrFail(
        basePython,
        ["-m", "venv", ...(recreate ? ["--clear"] : []), venvDir],
        `Creating virtual environment with ${basePython}`
      );
    }
  }

  ensureVenvPip(pyExe);

  const pipArgs = [
    "-m",
    "pip",
    "install",
    ...(recreate ? ["--force-reinstall"] : []),
    "-r",
    REQUIREMENTS_FILE,
    ...(installFullWhisperX ? ["whisperx"] : []),
  ];
  runOrFail(
    pyExe,
    pipArgs,
    "Installing pinned transcription dependencies via managed venv pip"
  );

  // Verify imports, versions, and av.open(..., metadata_errors="ignore") compatibility.
  const verifyScript = [
    installFullWhisperX ? "import whisperx" : "",
    "import io, struct, sys, av, faster_whisper",
    "assert av.__version__ == '18.1.0', f'Expected av==18.1.0, got {av.__version__}'",
    "fw_ver = tuple(int(x) for x in faster_whisper.__version__.split('.')[:3])",
    "assert fw_ver >= (1, 2, 1), f'Expected faster-whisper>=1.2.1, got {faster_whisper.__version__}'",
    "wav = b'RIFF' + struct.pack('<I', 36) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 16000, 32000, 2, 16) + b'data' + struct.pack('<I', 0)",
    "c = av.open(io.BytesIO(wav), metadata_errors='ignore'); c.close()",
    "print(f'HotScript local transcription runtime OK (python={sys.version.split()[0]}, faster-whisper={faster_whisper.__version__}, av={av.__version__})')",
  ]
    .filter(Boolean)
    .join("; ");

  runOrFail(
    pyExe,
    ["-c", verifyScript],
    "Verifying faster-whisper, av==18.1.0, and av.open(metadata_errors='ignore')"
  );

  console.log(`\n[setup:transcription] Ready! HotScript will auto-detect:\n  ${pyExe}`);
}

try {
  main();
} catch (err) {
  console.error(`\n[setup:transcription] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
