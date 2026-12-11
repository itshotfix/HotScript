import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createHostPlatformEnv,
  getTranscriptionConfigPath,
  type PlatformEnv,
} from "./paths";
import type {
  ComputeDeviceOption,
  PreferredEngineOption,
  TranscriptionConfig,
} from "./types";

const VALID_ENGINES = new Set<PreferredEngineOption>([
  "auto",
  "whisperx",
  "faster-whisper",
  "whisper-cpp",
]);

const VALID_DEVICES = new Set<ComputeDeviceOption>([
  "auto",
  "cuda",
  "mps",
  "metal",
  "cpu",
]);

export function sanitizeTranscriptionConfig(
  raw: unknown
): TranscriptionConfig {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: TranscriptionConfig = {};

  if (typeof obj.customPythonPath === "string" && obj.customPythonPath.trim()) {
    out.customPythonPath = obj.customPythonPath.trim();
  }
  if (typeof obj.customBinaryPath === "string" && obj.customBinaryPath.trim()) {
    out.customBinaryPath = obj.customBinaryPath.trim();
  }
  if (
    typeof obj.customWhisperCppModelPath === "string" &&
    obj.customWhisperCppModelPath.trim()
  ) {
    out.customWhisperCppModelPath = obj.customWhisperCppModelPath.trim();
  }
  if (
    typeof obj.preferredEngine === "string" &&
    VALID_ENGINES.has(obj.preferredEngine as PreferredEngineOption)
  ) {
    out.preferredEngine = obj.preferredEngine as PreferredEngineOption;
  }
  if (typeof obj.preferredModel === "string" && obj.preferredModel.trim()) {
    out.preferredModel = obj.preferredModel.trim();
  }
  if (
    typeof obj.preferredDevice === "string" &&
    VALID_DEVICES.has(obj.preferredDevice as ComputeDeviceOption)
  ) {
    out.preferredDevice = obj.preferredDevice as ComputeDeviceOption;
  }
  return out;
}

export function loadTranscriptionConfig(
  pEnv: PlatformEnv = createHostPlatformEnv()
): TranscriptionConfig {
  const configPath = getTranscriptionConfigPath(pEnv);
  if (!existsSync(configPath)) return {};
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8"));
    return sanitizeTranscriptionConfig(raw);
  } catch {
    return {};
  }
}

export function saveTranscriptionConfig(
  patch: Partial<TranscriptionConfig>,
  pEnv: PlatformEnv = createHostPlatformEnv()
): TranscriptionConfig {
  const configPath = getTranscriptionConfigPath(pEnv);
  const current = loadTranscriptionConfig(pEnv);
  const merged: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === "" || v === null || v === undefined) {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  const clean = sanitizeTranscriptionConfig(merged);
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(clean, null, 2) + "\n", "utf8");
  return clean;
}
