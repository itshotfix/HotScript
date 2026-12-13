import type { WordNormalization } from "../hinglish";
import type { TranscriptLanguage } from "../languages";
import type { Word } from "../types";

export type SupportedPlatform = "darwin" | "win32" | "linux";

export type TranscriptionEngineKind =
  | "whisperx"
  | "faster-whisper"
  | "whisper-cpp";

export type PreferredEngineOption = TranscriptionEngineKind | "auto";

export type ComputeDeviceOption = "auto" | "cuda" | "mps" | "metal" | "cpu";

export type CandidateSource =
  | "config"
  | "env"
  | "project-venv"
  | "app-data"
  | "active-venv"
  | "conda"
  | "homebrew"
  | "pyenv"
  | "system-path"
  | "windows-legacy";

export interface TranscriptionConfig {
  /** Explicit user-selected Python executable (e.g., inside a venv). */
  customPythonPath?: string;
  /** Explicit user-selected native CLI executable (e.g., whisper-cli). */
  customBinaryPath?: string;
  /** Optional ggml model file path for whisper.cpp. */
  customWhisperCppModelPath?: string;
  /** Preferred local engine ("auto" chooses best available). */
  preferredEngine?: PreferredEngineOption;
  /** Preferred Whisper model identifier (e.g., "large-v3", "medium", "small", "base"). */
  preferredModel?: string;
  /** Preferred compute device ("auto", "cuda", "mps", "metal", "cpu"). */
  preferredDevice?: ComputeDeviceOption;
}

export interface PythonPackageCapabilities {
  whisperx: boolean;
  fasterWhisper: boolean;
  fasterWhisperVersion?: string;
  avVersion?: string;
  avMetadataErrorsSupported?: boolean;
  torch: boolean;
  ctranslate2: boolean;
  cuda: boolean;
  mps: boolean;
}

export interface RuntimeProbeCandidate {
  path: string;
  kind: "python" | "whisper-cpp";
  source: CandidateSource;
  exists: boolean;
  usable: boolean;
  engine?: TranscriptionEngineKind;
  version?: string;
  packages?: PythonPackageCapabilities;
  modelPath?: string;
  reason?: string;
  incompatibleReason?: "pyav-metadata-errors";
  canAutoRepair?: boolean;
}

export interface AvailableEngineSummary {
  engine: TranscriptionEngineKind;
  executable: string;
  source: CandidateSource;
  device: string;
  version?: string;
  modelPath?: string;
}

export interface PlatformSetupGuidance {
  summary: string;
  setupCommand: string;
  setupSteps: string[];
  envVars: string[];
}

export interface RuntimeDiagnostics {
  platform: NodeJS.Platform;
  arch: string;
  osLabel: string;
  ready: boolean;
  activeEngine: TranscriptionEngineKind | null;
  activeExecutable: string | null;
  activeSource: CandidateSource | null;
  activeModelPath?: string | null;
  computeDevice: string;
  model: string;
  runnerScript: string;
  configPath: string;
  diagnosticLogPath?: string;
  lastFailure?: import("./diagnostics").TranscriptionFailureReport | null;
  config: TranscriptionConfig;
  availableEngines: AvailableEngineSummary[];
  checkedCandidates: RuntimeProbeCandidate[];
  fallbackAvailable: "browser-wasm";
  guidance: PlatformSetupGuidance;
  errorCode?: string;
  errorMessage?: string;
}

export interface TranscriptionProgressEvent {
  stage?: string;
  message: string;
  value?: number | null;
  partial?: string;
  /** Words of one segment the engine just finished, for the live preview. */
  previewWords?: Word[];
  /** Drop the preview so far (the engine restarted, e.g. GPU -> CPU). */
  previewReset?: boolean;
}

export interface TranscriptionJobResult {
  words: Word[];
  rawWords: Word[];
  normalizations: WordNormalization[];
  language: TranscriptLanguage;
  detectedLanguage: string;
  engine: TranscriptionEngineKind;
  device: string;
  speechSegments: Array<[number, number]>;
  warnings: string[];
}

export interface LocalTranscriptionAdapter {
  readonly kind: TranscriptionEngineKind;
  transcribe(params: {
    inputWavPath: string;
    outputDir: string;
    language: TranscriptLanguage;
    model: string;
    device: ComputeDeviceOption;
    executable: string;
    modelPath?: string;
    runnerScript: string;
    emitProgress: boolean;
    signal?: AbortSignal;
    onProgress?: (event: TranscriptionProgressEvent) => void;
    onStageDiagnostic?: (entry: import("./diagnostics").StageDiagnosticEntry) => void;
  }): Promise<TranscriptionJobResult>;
}
