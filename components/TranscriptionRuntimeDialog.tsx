"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  RefreshCw,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import {
  formatDiagnosticsReportText,
  sanitizeDiagnosticText,
  type TranscriptionFailureReport,
} from "@/lib/transcription/diagnostics";
import type {
  ComputeDeviceOption,
  PreferredEngineOption,
  RuntimeDiagnostics,
  TranscriptionConfig,
} from "@/lib/transcription/types";

export async function fetchLocalRuntimeStatus(
  refresh = false
): Promise<RuntimeDiagnostics | null> {
  if (typeof window === "undefined") return null;
  if (window.rescriptDesktop?.transcription) {
    return window.rescriptDesktop.transcription.getStatus(refresh);
  }
  const resp = await fetch(`/api/transcribe${refresh ? "?refresh=1" : ""}`, {
    cache: "no-store",
  });
  if (!resp.ok) return null;
  return (await resp.json()) as RuntimeDiagnostics;
}

export async function saveLocalRuntimeConfig(
  patch: Partial<TranscriptionConfig>
): Promise<RuntimeDiagnostics | null> {
  if (typeof window === "undefined") return null;
  if (window.rescriptDesktop?.transcription) {
    return window.rescriptDesktop.transcription.updateConfig(patch);
  }
  const resp = await fetch("/api/transcribe", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Failed to save runtime settings (${resp.status})`);
  }
  return (await resp.json()) as RuntimeDiagnostics;
}

export async function repairLocalRuntime(
  targetPythonPath?: string
): Promise<RuntimeDiagnostics | null> {
  if (typeof window === "undefined") return null;
  if (window.rescriptDesktop?.transcription?.repair) {
    return window.rescriptDesktop.transcription.repair(targetPythonPath);
  }
  const resp = await fetch("/api/transcribe", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "repair",
      ...(targetPythonPath ? { targetPythonPath } : {}),
    }),
  });
  if (!resp.ok) {
    const body = (await resp.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Failed to repair runtime (${resp.status})`);
  }
  return (await resp.json()) as RuntimeDiagnostics;
}

const ENGINE_OPTIONS: Array<{ value: PreferredEngineOption; label: string }> = [
  { value: "auto", label: "Auto (Best Available)" },
  { value: "whisperx", label: "WhisperX (Python + Alignment)" },
  { value: "faster-whisper", label: "Faster-Whisper (Python)" },
  { value: "whisper-cpp", label: "whisper.cpp (Native CLI)" },
];

const MODEL_OPTIONS = [
  "large-v3",
  "large-v3-turbo",
  "medium",
  "small",
  "base",
];

const DEVICE_OPTIONS: Array<{ value: ComputeDeviceOption; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "cpu", label: "CPU" },
  { value: "cuda", label: "CUDA (NVIDIA GPU)" },
  { value: "mps", label: "MPS (Apple Silicon)" },
  { value: "metal", label: "Metal (whisper.cpp)" },
];

export default function TranscriptionRuntimeDialog({
  failureReport,
  onClose,
  onUpdated,
}: {
  failureReport?: TranscriptionFailureReport | null;
  onClose: () => void;
  onUpdated?: (diag: RuntimeDiagnostics) => void;
}) {
  const [diag, setDiag] = useState<RuntimeDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [preferredEngine, setPreferredEngine] =
    useState<PreferredEngineOption>("auto");
  const [preferredModel, setPreferredModel] = useState("large-v3");
  const [preferredDevice, setPreferredDevice] =
    useState<ComputeDeviceOption>("auto");
  const [customPythonPath, setCustomPythonPath] = useState("");
  const [customBinaryPath, setCustomBinaryPath] = useState("");
  const [customWhisperCppModelPath, setCustomWhisperCppModelPath] =
    useState("");

  const applyDiagnostics = useCallback(
    (next: RuntimeDiagnostics | null) => {
      setDiag(next);
      if (!next) return;
      setPreferredEngine(next.config.preferredEngine ?? "auto");
      setPreferredModel(next.config.preferredModel ?? next.model ?? "large-v3");
      setPreferredDevice(next.config.preferredDevice ?? "auto");
      setCustomPythonPath(next.config.customPythonPath ?? "");
      setCustomBinaryPath(next.config.customBinaryPath ?? "");
      setCustomWhisperCppModelPath(next.config.customWhisperCppModelPath ?? "");
      onUpdated?.(next);
    },
    [onUpdated]
  );

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchLocalRuntimeStatus(refresh);
        if (!res) {
          setError("Local runtime status endpoint is unavailable in this build.");
        } else {
          applyDiagnostics(res);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not inspect local transcription runtime."
        );
      } finally {
        setLoading(false);
      }
    },
    [applyDiagnostics]
  );

  useEffect(() => {
    let cancelled = false;
    void fetchLocalRuntimeStatus(false)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setError("Local runtime status endpoint is unavailable in this build.");
        } else {
          applyDiagnostics(res);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "Could not inspect local transcription runtime."
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applyDiagnostics]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const next = await saveLocalRuntimeConfig({
        preferredEngine,
        preferredModel: preferredModel.trim() || "large-v3",
        preferredDevice,
        customPythonPath: customPythonPath.trim() || undefined,
        customBinaryPath: customBinaryPath.trim() || undefined,
        customWhisperCppModelPath:
          customWhisperCppModelPath.trim() || undefined,
      });
      if (next) applyDiagnostics(next);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save runtime settings."
      );
    } finally {
      setSaving(false);
    }
  };

  const repairableCandidate = diag?.checkedCandidates.find(
    (c) => c.incompatibleReason === "pyav-metadata-errors" && c.canAutoRepair
  );

  const handleRepair = async () => {
    setRepairing(true);
    setError(null);
    try {
      const next = await repairLocalRuntime(repairableCandidate?.path);
      if (next) applyDiagnostics(next);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to repair local runtime."
      );
    } finally {
      setRepairing(false);
    }
  };

  const activeCandidate = diag?.checkedCandidates.find(
    (c) => c.kind === "python" && (c.path === diag.activeExecutable || c.usable)
  );
  const resolvedFailure: TranscriptionFailureReport | null = (() => {
    const base = failureReport ?? diag?.lastFailure ?? null;
    if (!base) return null;
    return {
      ...base,
      dependencies: {
        python: base.dependencies?.python ?? activeCandidate?.version ?? null,
        fasterWhisper:
          base.dependencies?.fasterWhisper ??
          activeCandidate?.packages?.fasterWhisperVersion ??
          null,
        pyav:
          base.dependencies?.pyav ?? activeCandidate?.packages?.avVersion ?? null,
      },
      diagnosticLogPath: base.diagnosticLogPath ?? diag?.diagnosticLogPath ?? null,
    };
  })();

  const handleCopyDiagnostics = async () => {
    if (!resolvedFailure) return;
    const text = formatDiagnosticsReportText(resolvedFailure);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2500);
    } catch {
      // Fallback when clipboard permission is restricted
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2500);
    }
  };

  const isWindows = diag?.platform === "win32";
  const pythonPlaceholder = isWindows
    ? "C:\\Users\\you\\AppData\\Local\\HotScript\\whisperx\\.venv\\Scripts\\python.exe"
    : diag?.platform === "darwin"
      ? "/Users/you/Library/Application Support/HotScript/whisperx/.venv/bin/python"
      : "/home/you/.local/share/hotscript/whisperx/.venv/bin/python";

  return (
    <div
      className="app-no-drag fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-sm dark:bg-black/60"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Local Transcription Runtime"
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-neutral-200/80 bg-white shadow-2xl shadow-neutral-950/15 dark:border-neutral-800 dark:bg-neutral-900 dark:shadow-black/60"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4 dark:border-neutral-800">
          <div className="flex items-center gap-2">
            <Cpu size={16} className="text-neutral-500 dark:text-neutral-400" />
            <h2 className="text-[15px] font-semibold text-neutral-900 dark:text-neutral-50">
              Local Transcription Runtime
            </h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading || saving}
              title="Re-scan local runtimes"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {resolvedFailure && (
            <div
              data-testid="failure-diagnostics-report"
              className="rounded-xl border border-red-200/90 bg-red-50/70 p-3.5 dark:border-red-900/50 dark:bg-red-950/30"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-red-800 dark:text-red-300">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>Last Failure Diagnostics</span>
                </div>
                <button
                  type="button"
                  data-testid="copy-diagnostics-button"
                  onClick={() => void handleCopyDiagnostics()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 text-[11px] font-medium text-red-800 transition hover:bg-red-50 dark:border-red-800/60 dark:bg-neutral-900 dark:text-red-200 dark:hover:bg-red-950/50"
                >
                  {copiedReport ? (
                    <>
                      <Check size={12} />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} />
                      <span>Copy diagnostics</span>
                    </>
                  )}
                </button>
              </div>
              <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] text-neutral-700 dark:text-neutral-200">
                <dt className="text-neutral-500 dark:text-neutral-400">Error ID</dt>
                <dd className="font-mono text-[10.5px]">{resolvedFailure.errorId}</dd>
                <dt className="text-neutral-500 dark:text-neutral-400">Date &amp; time</dt>
                <dd className="font-mono text-[10.5px]">{resolvedFailure.timestamp}</dd>
                <dt className="text-neutral-500 dark:text-neutral-400">Failed stage</dt>
                <dd className="font-mono text-[10.5px]">{resolvedFailure.failedStage}</dd>
                <dt className="text-neutral-500 dark:text-neutral-400">Last OK stage</dt>
                <dd className="font-mono text-[10.5px]">
                  {resolvedFailure.lastSuccessfulStage ?? "none"}
                </dd>
                <dt className="text-neutral-500 dark:text-neutral-400">Error message</dt>
                <dd className="break-words font-mono text-[10.5px] text-red-800 dark:text-red-200">
                  {sanitizeDiagnosticText(resolvedFailure.message)}
                </dd>
                {typeof resolvedFailure.httpStatus === "number" && (
                  <>
                    <dt className="text-neutral-500 dark:text-neutral-400">HTTP status</dt>
                    <dd className="font-mono text-[10.5px]">{resolvedFailure.httpStatus}</dd>
                  </>
                )}
                {typeof resolvedFailure.pythonExitCode === "number" && (
                  <>
                    <dt className="text-neutral-500 dark:text-neutral-400">Python exit code</dt>
                    <dd className="font-mono text-[10.5px]">
                      {resolvedFailure.pythonExitCode}
                    </dd>
                  </>
                )}
                {(resolvedFailure.dependencies?.python ||
                  resolvedFailure.dependencies?.fasterWhisper ||
                  resolvedFailure.dependencies?.pyav) && (
                  <>
                    <dt className="text-neutral-500 dark:text-neutral-400">Dependencies</dt>
                    <dd className="font-mono text-[10.5px]">
                      {[
                        resolvedFailure.dependencies?.python
                          ? `Python ${resolvedFailure.dependencies.python}`
                          : null,
                        resolvedFailure.dependencies?.fasterWhisper
                          ? `faster-whisper ${resolvedFailure.dependencies.fasterWhisper}`
                          : null,
                        resolvedFailure.dependencies?.pyav
                          ? `PyAV ${resolvedFailure.dependencies.pyav}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </dd>
                  </>
                )}
                {resolvedFailure.diagnosticLogPath && (
                  <>
                    <dt className="text-neutral-500 dark:text-neutral-400">Local log</dt>
                    <dd className="break-all font-mono text-[10.5px]">
                      {sanitizeDiagnosticText(resolvedFailure.diagnosticLogPath)}
                    </dd>
                  </>
                )}
              </dl>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-red-700 dark:border-red-900/40 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          {diag && (
            <>
              <div
                className={`rounded-xl border px-3.5 py-3 ${
                  diag.ready
                    ? "border-emerald-200/80 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/30"
                    : "border-amber-200/80 bg-amber-50/60 dark:border-amber-900/50 dark:bg-amber-950/30"
                }`}
              >
                <div className="flex items-center gap-2">
                  {diag.ready ? (
                    <CheckCircle2
                      size={15}
                      className="shrink-0 text-emerald-600 dark:text-emerald-400"
                    />
                  ) : (
                    <Cpu
                      size={15}
                      className="shrink-0 text-amber-600 dark:text-amber-400"
                    />
                  )}
                  <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                    {diag.ready
                      ? `Ready — ${diag.activeEngine} (${diag.computeDevice})`
                      : "Local Python / CLI engine not configured"}
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] text-neutral-600 dark:text-neutral-300">
                  <dt className="text-neutral-400 dark:text-neutral-500">System</dt>
                  <dd>{diag.osLabel}</dd>
                  <dt className="text-neutral-400 dark:text-neutral-500">Executable</dt>
                  <dd className="break-all font-mono text-[10.5px]">
                    {diag.activeExecutable ?? "None detected (Browser Whisper fallback available)"}
                  </dd>
                  <dt className="text-neutral-400 dark:text-neutral-500">Model</dt>
                  <dd className="font-mono text-[10.5px]">
                    {diag.activeModelPath ?? diag.model}
                  </dd>
                  <dt className="text-neutral-400 dark:text-neutral-500">Config file</dt>
                  <dd className="break-all font-mono text-[10.5px]">
                    {diag.configPath}
                  </dd>
                  {diag.diagnosticLogPath && (
                    <>
                      <dt className="text-neutral-400 dark:text-neutral-500">Diagnostic log</dt>
                      <dd className="break-all font-mono text-[10.5px]">
                        {diag.diagnosticLogPath}
                      </dd>
                    </>
                  )}
                </dl>
              </div>

              {(!diag.ready || repairableCandidate) && (
                <div className="rounded-xl border border-neutral-200 bg-neutral-50/80 p-3.5 dark:border-neutral-800 dark:bg-neutral-950/50">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-semibold text-neutral-800 dark:text-neutral-200">
                      <Terminal size={13} />
                      Setup &amp; Repair ({diag.osLabel})
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleRepair()}
                      disabled={repairing || loading || saving}
                      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-neutral-950 px-2.5 text-[11px] font-medium text-white transition hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
                    >
                      <Wrench size={11} />
                      {repairing ? "Repairing…" : "Repair Environment"}
                    </button>
                  </div>
                  <p className="mb-2 text-[11px] leading-relaxed text-neutral-600 dark:text-neutral-400">
                    {repairableCandidate?.reason ?? diag.guidance.summary}
                  </p>
                  <code className="block rounded-lg bg-neutral-900 px-3 py-2 font-mono text-[11px] text-neutral-100 dark:bg-black">
                    {diag.guidance.setupCommand}
                  </code>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-neutral-600 dark:text-neutral-400">
                    {diag.guidance.setupSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-3 rounded-xl border border-neutral-200 p-3.5 dark:border-neutral-800">
                <p className="font-semibold text-neutral-800 dark:text-neutral-200">
                  Runtime Configuration
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Preferred engine
                    </span>
                    <select
                      value={preferredEngine}
                      onChange={(e) =>
                        setPreferredEngine(
                          e.target.value as PreferredEngineOption
                        )
                      }
                      className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                      {ENGINE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Model
                    </span>
                    <select
                      value={
                        MODEL_OPTIONS.includes(preferredModel)
                          ? preferredModel
                          : "large-v3"
                      }
                      onChange={(e) => setPreferredModel(e.target.value)}
                      className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                      {MODEL_OPTIONS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Compute device
                    </span>
                    <select
                      value={preferredDevice}
                      onChange={(e) =>
                        setPreferredDevice(
                          e.target.value as ComputeDeviceOption
                        )
                      }
                      className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-800 outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    >
                      {DEVICE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block">
                  <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                    Custom Python executable (optional)
                  </span>
                  <input
                    type="text"
                    value={customPythonPath}
                    onChange={(e) => setCustomPythonPath(e.target.value)}
                    placeholder={pythonPlaceholder}
                    className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2.5 font-mono text-[11px] text-neutral-800 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                  />
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      Custom whisper-cli path (optional)
                    </span>
                    <input
                      type="text"
                      value={customBinaryPath}
                      onChange={(e) => setCustomBinaryPath(e.target.value)}
                      placeholder={
                        isWindows
                          ? "C:\\tools\\whisper-cli.exe"
                          : "/opt/homebrew/bin/whisper-cli"
                      }
                      className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2.5 font-mono text-[11px] text-neutral-800 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      whisper.cpp GGML model path (optional)
                    </span>
                    <input
                      type="text"
                      value={customWhisperCppModelPath}
                      onChange={(e) =>
                        setCustomWhisperCppModelPath(e.target.value)
                      }
                      placeholder="~/.cache/whisper/ggml-large-v3.bin"
                      className="mt-1 block h-8 w-full rounded-lg border border-neutral-200 bg-white px-2.5 font-mono text-[11px] text-neutral-800 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                    />
                  </label>
                </div>
              </div>

              {diag.checkedCandidates.length > 0 && (
                <details className="rounded-xl border border-neutral-200 px-3.5 py-2.5 dark:border-neutral-800">
                  <summary className="cursor-pointer font-medium text-neutral-700 dark:text-neutral-300">
                    Inspected candidates ({diag.checkedCandidates.length})
                  </summary>
                  <ul className="mt-2 space-y-1.5 font-mono text-[10.5px]">
                    {diag.checkedCandidates.map((c) => (
                      <li
                        key={`${c.kind}:${c.path}`}
                        className="rounded-lg bg-neutral-50 px-2 py-1.5 dark:bg-neutral-950/60"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="break-all text-neutral-800 dark:text-neutral-200">
                            {c.path}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                              c.usable
                                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                                : "bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
                            }`}
                          >
                            {c.usable ? c.engine : c.exists ? "missing deps" : "not found"}
                          </span>
                        </div>
                        {c.reason && (
                          <p className="mt-0.5 font-sans text-[10.5px] text-neutral-500 dark:text-neutral-400">
                            {c.reason}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-neutral-100 px-5 py-3 dark:border-neutral-800">
          <button
            type="button"
            onClick={onClose}
            className="h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || loading}
            className="h-8 cursor-pointer rounded-full bg-neutral-950 px-3.5 text-xs font-medium text-white transition hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            {saving ? "Saving…" : "Save & Re-check"}
          </button>
        </div>
      </div>
    </div>
  );
}
