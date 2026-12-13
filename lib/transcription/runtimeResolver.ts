import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadTranscriptionConfig } from "./configStore";
import {
  buildPlatformSetupGuidance,
  buildRuntimeCandidates,
  createHostPlatformEnv,
  findWhisperCppModelPath,
  formatOsLabel,
  getHotScriptCacheDir,
  getTranscriptionConfigPath,
  getTranscriptionScriptsDir,
  type CandidateSpec,
  type PlatformEnv,
} from "./paths";
import type {
  AvailableEngineSummary,
  PythonPackageCapabilities,
  RuntimeDiagnostics,
  RuntimeProbeCandidate,
  TranscriptionConfig,
  TranscriptionEngineKind,
} from "./types";

const PROBE_PYTHON_SNIPPET = `
import importlib.util, io, json, struct, sys
def has(mod):
    try:
        return importlib.util.find_spec(mod) is not None
    except Exception:
        return False
cuda = False
mps = False
fw_ver = None
av_ver = None
av_meta_ok = None
if has("faster_whisper"):
    try:
        import faster_whisper
        fw_ver = getattr(faster_whisper, "__version__", None)
    except Exception:
        pass
if has("av"):
    try:
        import av
        av_ver = getattr(av, "__version__", None)
        wav = b"RIFF" + struct.pack("<I", 36) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16) + b"data" + struct.pack("<I", 0)
        c = av.open(io.BytesIO(wav), metadata_errors="ignore")
        c.close()
        av_meta_ok = True
    except TypeError:
        av_meta_ok = False
    except Exception:
        av_meta_ok = False
if has("torch"):
    try:
        import torch
        cuda = bool(torch.cuda.is_available())
        mps = bool(hasattr(torch.backends, "mps") and torch.backends.mps.is_available())
    except Exception:
        pass
print(json.dumps({
    "version": sys.version.split()[0],
    "whisperx": has("whisperx"),
    "fasterWhisper": has("faster_whisper"),
    "fasterWhisperVersion": fw_ver,
    "avVersion": av_ver,
    "avMetadataErrorsSupported": av_meta_ok,
    "torch": has("torch"),
    "ctranslate2": has("ctranslate2"),
    "cuda": cuda,
    "mps": mps,
}))
`.trim();

export interface CandidateProber {
  probePython(executablePath: string): {
    ok: boolean;
    version?: string;
    packages?: PythonPackageCapabilities;
    reason?: string;
  };
  probeWhisperCpp(executablePath: string): {
    ok: boolean;
    version?: string;
    reason?: string;
  };
}

export const defaultCandidateProber: CandidateProber = {
  probePython(executablePath: string) {
    const res = spawnSync(executablePath, ["-c", PROBE_PYTHON_SNIPPET], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      shell: false,
    });
    if (res.error) {
      return { ok: false, reason: res.error.message };
    }
    if (res.status !== 0) {
      return {
        ok: false,
        reason: (res.stderr || res.stdout || `exit code ${res.status}`)
          .trim()
          .slice(0, 300),
      };
    }
    try {
      const line = res.stdout.trim().split(/\r?\n/).at(-1) ?? "";
      const parsed = JSON.parse(line) as {
        version: string;
        whisperx: boolean;
        fasterWhisper: boolean;
        fasterWhisperVersion?: string | null;
        avVersion?: string | null;
        avMetadataErrorsSupported?: boolean | null;
        torch: boolean;
        ctranslate2: boolean;
        cuda: boolean;
        mps: boolean;
      };
      return {
        ok: true,
        version: parsed.version,
        packages: {
          whisperx: Boolean(parsed.whisperx),
          fasterWhisper: Boolean(parsed.fasterWhisper),
          ...(parsed.fasterWhisperVersion
            ? { fasterWhisperVersion: parsed.fasterWhisperVersion }
            : {}),
          ...(parsed.avVersion ? { avVersion: parsed.avVersion } : {}),
          ...(typeof parsed.avMetadataErrorsSupported === "boolean"
            ? { avMetadataErrorsSupported: parsed.avMetadataErrorsSupported }
            : {}),
          torch: Boolean(parsed.torch),
          ctranslate2: Boolean(parsed.ctranslate2),
          cuda: Boolean(parsed.cuda),
          mps: Boolean(parsed.mps),
        },
      };
    } catch {
      return { ok: false, reason: "Unexpected output while probing Python environment." };
    }
  },

  probeWhisperCpp(executablePath: string) {
    const res = spawnSync(executablePath, ["--help"], {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
      shell: false,
    });
    if (res.error) {
      return { ok: false, reason: res.error.message };
    }
    const text = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    if (res.status === 0 || text.includes("--output-json") || text.includes("whisper")) {
      return { ok: true, version: "whisper.cpp" };
    }
    return { ok: false, reason: `whisper-cli returned exit code ${res.status}` };
  },
};

function selectComputeDeviceLabel(
  platform: NodeJS.Platform,
  arch: string,
  engine: TranscriptionEngineKind,
  requested: string,
  packages?: PythonPackageCapabilities
): string {
  if (requested && requested !== "auto") return requested;
  if (engine === "whisper-cpp") {
    return platform === "darwin" && arch === "arm64" ? "metal" : "cpu";
  }
  if (packages?.cuda) return "cuda";
  if (platform === "darwin" && arch === "arm64") {
    // faster-whisper decodes on CTranslate2's Metal backend and falls back to
    // the CPU on any GPU error; the WhisperX path has no Metal loader.
    return engine === "faster-whisper" ? "Apple Silicon GPU (CPU fallback)" : "cpu (Apple Silicon)";
  }
  return "cpu";
}

let cachedDiagnostics: { at: number; value: RuntimeDiagnostics } | null = null;
const CACHE_TTL_MS = 15_000;

export function invalidateRuntimeDiagnosticsCache(): void {
  cachedDiagnostics = null;
}

export function resolveLocalTranscriptionRuntime(options?: {
  pEnv?: PlatformEnv;
  config?: TranscriptionConfig;
  prober?: CandidateProber;
  refresh?: boolean;
}): RuntimeDiagnostics {
  const isDefaultHostCall = !options?.pEnv && !options?.config && !options?.prober;
  if (
    isDefaultHostCall &&
    !options?.refresh &&
    cachedDiagnostics &&
    Date.now() - cachedDiagnostics.at < CACHE_TTL_MS
  ) {
    return cachedDiagnostics.value;
  }

  const pEnv = options?.pEnv ?? createHostPlatformEnv();
  const config = options?.config ?? loadTranscriptionConfig(pEnv);
  const prober = options?.prober ?? defaultCandidateProber;
  const checkExists = pEnv.existsSync ?? existsSync;
  const configPath = getTranscriptionConfigPath(pEnv);
  const diagnosticLogPath = path.join(
    getHotScriptCacheDir(pEnv),
    "logs",
    "transcription-diagnostics.log"
  );
  const runnerScript = path.join(
    getTranscriptionScriptsDir(pEnv),
    "whisperx_transcribe.py"
  );

  const model =
    config.preferredModel?.trim() ||
    pEnv.env.HOTSCRIPT_WHISPERX_MODEL?.trim() ||
    "large-v3";
  const requestedDevice =
    config.preferredDevice?.trim() ||
    pEnv.env.HOTSCRIPT_WHISPERX_DEVICE?.trim() ||
    "auto";
  const preferredEngine = config.preferredEngine ?? "auto";

  const candidateSpecs: CandidateSpec[] = buildRuntimeCandidates(pEnv, config);
  const checkedCandidates: RuntimeProbeCandidate[] = [];
  const availableEngines: AvailableEngineSummary[] = [];
  const seenEngineExecutables = new Set<string>();
  const whisperCppModelPath = findWhisperCppModelPath(pEnv, config);

  const registerAvailable = (entry: AvailableEngineSummary) => {
    const key = `${entry.engine}:${entry.executable}`;
    if (seenEngineExecutables.has(key)) return;
    seenEngineExecutables.add(key);
    availableEngines.push(entry);
  };

  for (const spec of candidateSpecs) {
    const exists = checkExists(spec.path);
    if (!exists) {
      // Only record explicit config / env / primary managed paths as missing to keep diagnostics concise.
      if (
        spec.source === "config" ||
        spec.source === "env" ||
        spec.source === "app-data" ||
        spec.source === "project-venv"
      ) {
        checkedCandidates.push({
          path: spec.path,
          kind: spec.kind,
          source: spec.source,
          exists: false,
          usable: false,
          reason: "File does not exist",
        });
      }
      continue;
    }

    if (spec.kind === "python") {
      const probe = prober.probePython(spec.path);
      if (!probe.ok || !probe.packages) {
        checkedCandidates.push({
          path: spec.path,
          kind: "python",
          source: spec.source,
          exists: true,
          usable: false,
          reason: probe.reason ?? "Failed to execute Python interpreter",
        });
        continue;
      }
      const pkgs = probe.packages;
      // Validate PyAV compatibility before accepting faster-whisper / whisperx.
      // faster-whisper >= 1.2.1 passes metadata_errors="ignore" to av.open(),
      // which raises TypeError on PyAV 19.x. Require av==18.1.0 (or any PyAV
      // that supports metadata_errors).
      if (pkgs.fasterWhisper && pkgs.avMetadataErrorsSupported === false) {
        const canAutoRepair =
          spec.source === "app-data" || spec.source === "project-venv";
        checkedCandidates.push({
          path: spec.path,
          kind: "python",
          source: spec.source,
          exists: true,
          usable: false,
          version: probe.version,
          packages: pkgs,
          incompatibleReason: "pyav-metadata-errors",
          canAutoRepair,
          reason: `Incompatible PyAV ${pkgs.avVersion ?? "version"} with faster-whisper ${pkgs.fasterWhisperVersion ?? ""} (requires av==18.1.0).`,
        });
        continue;
      }
      if (pkgs.whisperx && pkgs.fasterWhisper && pkgs.torch) {
        const device = selectComputeDeviceLabel(
          pEnv.platform,
          pEnv.arch,
          "whisperx",
          requestedDevice,
          pkgs
        );
        checkedCandidates.push({
          path: spec.path,
          kind: "python",
          source: spec.source,
          exists: true,
          usable: true,
          engine: "whisperx",
          version: probe.version,
          packages: pkgs,
        });
        registerAvailable({
          engine: "whisperx",
          executable: spec.path,
          source: spec.source,
          device,
          version: probe.version,
        });
        // A WhisperX environment can also run faster-whisper directly if requested.
        registerAvailable({
          engine: "faster-whisper",
          executable: spec.path,
          source: spec.source,
          device: selectComputeDeviceLabel(
            pEnv.platform,
            pEnv.arch,
            "faster-whisper",
            requestedDevice,
            pkgs
          ),
          version: probe.version,
        });
      } else if (pkgs.fasterWhisper) {
        const device = selectComputeDeviceLabel(
          pEnv.platform,
          pEnv.arch,
          "faster-whisper",
          requestedDevice,
          pkgs
        );
        checkedCandidates.push({
          path: spec.path,
          kind: "python",
          source: spec.source,
          exists: true,
          usable: true,
          engine: "faster-whisper",
          version: probe.version,
          packages: pkgs,
        });
        registerAvailable({
          engine: "faster-whisper",
          executable: spec.path,
          source: spec.source,
          device,
          version: probe.version,
        });
      } else {
        checkedCandidates.push({
          path: spec.path,
          kind: "python",
          source: spec.source,
          exists: true,
          usable: false,
          version: probe.version,
          packages: pkgs,
          reason: "Missing whisperx and faster-whisper packages",
        });
      }
    } else {
      const probe = prober.probeWhisperCpp(spec.path);
      if (!probe.ok) {
        checkedCandidates.push({
          path: spec.path,
          kind: "whisper-cpp",
          source: spec.source,
          exists: true,
          usable: false,
          reason: probe.reason ?? "Failed to execute whisper-cli",
        });
        continue;
      }
      if (!whisperCppModelPath) {
        checkedCandidates.push({
          path: spec.path,
          kind: "whisper-cpp",
          source: spec.source,
          exists: true,
          usable: false,
          version: probe.version,
          reason:
            "whisper-cli found, but no multilingual GGML model (*.bin) was found. Set HOTSCRIPT_WHISPER_CPP_MODEL or configure a model path.",
        });
        continue;
      }
      const device = selectComputeDeviceLabel(
        pEnv.platform,
        pEnv.arch,
        "whisper-cpp",
        requestedDevice
      );
      checkedCandidates.push({
        path: spec.path,
        kind: "whisper-cpp",
        source: spec.source,
        exists: true,
        usable: true,
        engine: "whisper-cpp",
        version: probe.version,
        modelPath: whisperCppModelPath,
      });
      registerAvailable({
        engine: "whisper-cpp",
        executable: spec.path,
        source: spec.source,
        device,
        version: probe.version,
        modelPath: whisperCppModelPath,
      });
    }
  }

  // Pick the active engine respecting explicit preference, otherwise best priority:
  // whisperx > faster-whisper > whisper-cpp. On Apple Silicon faster-whisper
  // leads: it runs on the Apple GPU (about 2x the CPU), while the WhisperX path
  // decodes on the CPU only, in batched 30 s chunks that drop retakes.
  const autoOrder: TranscriptionEngineKind[] =
    pEnv.platform === "darwin" && pEnv.arch === "arm64"
      ? ["faster-whisper", "whisperx", "whisper-cpp"]
      : ["whisperx", "faster-whisper", "whisper-cpp"];
  const priorityOrder: TranscriptionEngineKind[] =
    preferredEngine !== "auto"
      ? [preferredEngine, ...autoOrder.filter((e) => e !== preferredEngine)]
      : autoOrder;

  let selected: AvailableEngineSummary | null = null;
  for (const kind of priorityOrder) {
    const match = availableEngines.find((e) => e.engine === kind);
    if (match) {
      selected = match;
      break;
    }
  }

  const guidance = buildPlatformSetupGuidance(pEnv);
  const diagnostics: RuntimeDiagnostics = {
    platform: pEnv.platform,
    arch: pEnv.arch,
    osLabel: formatOsLabel(pEnv.platform, pEnv.arch),
    ready: Boolean(selected),
    activeEngine: selected?.engine ?? null,
    activeExecutable: selected?.executable ?? null,
    activeSource: selected?.source ?? null,
    activeModelPath: selected?.modelPath ?? null,
    computeDevice: selected?.device ?? requestedDevice,
    model,
    runnerScript,
    configPath,
    diagnosticLogPath,
    config,
    availableEngines,
    checkedCandidates,
    fallbackAvailable: "browser-wasm",
    guidance,
    ...(selected
      ? {}
      : {
          errorCode: "NO_LOCAL_RUNTIME",
          errorMessage: guidance.summary,
        }),
  };

  if (isDefaultHostCall) {
    cachedDiagnostics = { at: Date.now(), value: diagnostics };
  }
  return diagnostics;
}
