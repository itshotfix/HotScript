"use client";

import { useCallback, useEffect, useRef } from "react";
import { en } from "@/lib/i18n/messages/en";
import {
  findOversizedWordCandidates,
  findUncoveredSpeechCandidates,
  speechFramesFromSegments,
} from "@/lib/disfluencies";
import { detectFillerCandidates } from "@/lib/fillers";
import { normalizeHinglishWords } from "@/lib/hinglish";
import { detectAcousticProlongations } from "@/lib/prolongations";
import {
  INDIC_ENGINE_ONLY_MESSAGE,
  requiresIndicEngine,
  TRANSCRIPT_LANGUAGES,
} from "@/lib/languages";
import { isModelId } from "@/lib/models";
import { reportError } from "@/lib/sentry";
import { useEditorStore } from "@/lib/store";
import { trackEvent } from "@/lib/telemetry";
import { energySpeechFrames, VAD_SAMPLE_RATE } from "@/lib/vad";
import {
  createErrorId,
  createStageTracker,
  sanitizeDiagnosticText,
  type StageDiagnosticEntry,
  type TranscriptionFailureReport,
  type TranscriptionStageName,
} from "@/lib/transcription/diagnostics";
import {
  mapBackendTranscriptionProgress,
  USER_TRANSCRIPTION_FAILED_TITLE,
} from "@/lib/transcriptionProgress";
import type { WorkerResponse } from "@/lib/types";

const FRONTEND_STREAM_STALL_MS = 10 * 60 * 1000;

function logClientStage(entry: StageDiagnosticEntry) {
  console.info("[HotScript:stage]", JSON.stringify(entry));
}

let activeWorker: Worker | null = null;
let activeWhisperXRequest: AbortController | null = null;
let activeDesktopTranscriptionJobId: string | null = null;
/**
 * Retains the most recently extracted 16 kHz PCM buffer for the active media
 * file so error recovery actions (Retry local engine / Switch to Browser
 * Whisper) can re-run immediately without re-extracting audio.
 */
let cachedAudioForRecovery: { file: File | null; audio: Float32Array } | null = null;

export function getCachedTranscriptionAudio(file: File | null): Float32Array | null {
  if (!file || !cachedAudioForRecovery || cachedAudioForRecovery.file !== file) {
    return null;
  }
  return cachedAudioForRecovery.audio;
}

/** Stop an in-flight ASR job (e.g. after importing a transcript). */
export function cancelTranscription() {
  activeWorker?.terminate();
  activeWorker = null;
  activeWhisperXRequest?.abort();
  activeWhisperXRequest = null;
  if (activeDesktopTranscriptionJobId && typeof window !== "undefined") {
    const id = activeDesktopTranscriptionJobId;
    activeDesktopTranscriptionJobId = null;
    void window.rescriptDesktop?.transcription?.cancel(id).catch(() => {});
  }
}

function encodePcm16Wav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeText = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, value < 0 ? value * 32768 : value * 32767, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/** Owns the transcription web worker and pipes its messages into the store. */
export function useTranscriber(options?: { cancelOnUnmount?: boolean }) {
  const workerRef = useRef<Worker | null>(null);
  const cancelOnUnmount = options?.cancelOnUnmount ?? false;

  useEffect(() => {
    if (!cancelOnUnmount) return;
    return () => {
      cancelTranscription();
      workerRef.current = null;
    };
  }, [cancelOnUnmount]);

  const transcribe = useCallback((audio: Float32Array, duration: number) => {
    const store = useEditorStore.getState();
    if (!isModelId(store.source)) {
      store.setError(en["error.selectModel"]);
      return;
    }
    const model = store.source;
    const transcriptLanguage = store.transcriptLanguage;
    if (requiresIndicEngine(transcriptLanguage)) {
      // Browser models are Whisper/Parakeet: neither knows this language.
      store.setError(INDIC_ENGINE_ONLY_MESSAGE(TRANSCRIPT_LANGUAGES[transcriptLanguage].label));
      return;
    }
    cachedAudioForRecovery = { file: store.videoFile, audio: new Float32Array(audio) };
    store.setStatus("transcribing");
    store.setProgress({ message: "", value: mapBackendTranscriptionProgress(0) });

    // Always start a fresh worker so a prior cancel can't leave us without one.
    cancelTranscription();
    workerRef.current = new Worker(
      new URL("../workers/transcription.worker.ts", import.meta.url),
      { type: "module" }
    );
    activeWorker = workerRef.current;
    workerRef.current.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const s = useEditorStore.getState();
      // An imported transcript sets skipTranscription; ignore late ASR results.
      if (s.skipTranscription) return;
      const msg = event.data;
      switch (msg.type) {
        case "progress":
          s.setProgress({
            message: "",
            value: mapBackendTranscriptionProgress(msg.value),
          });
          break;
        case "partial":
          break;
        case "complete": {
          const browserTracker = createStageTracker(logClientStage);
          browserTracker.start("transcript_normalization");
          browserTracker.start("script_conversion");
          const normRes = normalizeHinglishWords(msg.words, transcriptLanguage);
          const normalized = normRes.words;
          browserTracker.end("script_conversion", "ok", {
            detail: `urduToDevanagari=${normRes.changes.filter((c) => c.rule === "urdu-to-devanagari").length}`,
          });
          browserTracker.end("transcript_normalization", "ok", {
            detail: `words=${normalized.length}`,
          });
          browserTracker.start("frontend_transcript_import");
          s.setWords(normalized);
          browserTracker.end("frontend_transcript_import", "ok", {
            detail: `importedWords=${normalized.length}`,
          });
          browserTracker.start("editor_ready");
          s.setProgress({ message: "", value: 1 });
          s.setStatus("ready");
          s.setPartialText("");
          browserTracker.end("editor_ready", "ok", {
            detail: `status=${useEditorStore.getState().status}`,
          });
          // Which model and language actually get used, to prioritise backends.
          // Nothing about the media itself — not its length, not the text.
          trackEvent("transcription_completed", {
            model,
            language: transcriptLanguage,
          });
          // Drop the worker (and its ORT heaps) before the user exports.
          // Every transcribe() already starts a fresh worker, so keeping this
          // one alive only competes with ffmpeg.wasm for renderer memory —
          // especially painful in Electron, where a second 1 GiB core load
          // after ASR is what made "ffmpeg not starting" show up on export.
          cancelTranscription();
          workerRef.current = null;
          break;
        }
        case "error":
          console.error("[HotScript:browser-transcription]", msg.message);
          s.setTranscriptionFailure({
            errorId: createErrorId(),
            timestamp: new Date().toISOString(),
            failedStage: "speech_recognition",
            lastSuccessfulStage: "audio_preparation",
            message: sanitizeDiagnosticText(msg.message),
            engine: model,
          });
          s.setError(USER_TRANSCRIPTION_FAILED_TITLE);
          // A connection that dropped mid-download is the user's network, and
          // the worker already retried it. There is no stack to act on, so
          // reporting it only spends quota on an issue we cannot fix.
          if (msg.cause !== "network") {
            // Worker errors cross a postMessage boundary, so the original stack
            // is already gone by here — send the message with a stage tag.
            reportError(new Error(msg.message), "transcription");
          }
          break;
      }
    };
    workerRef.current.onerror = (err) => {
      const s = useEditorStore.getState();
      if (s.skipTranscription) return;
      console.error("[HotScript:browser-worker]", err);
      s.setTranscriptionFailure({
        errorId: createErrorId(),
        timestamp: new Date().toISOString(),
        failedStage: "speech_recognition",
        lastSuccessfulStage: "audio_preparation",
        message: sanitizeDiagnosticText(err.message || en["error.workerCrashed"]),
        engine: model,
      });
      s.setError(USER_TRANSCRIPTION_FAILED_TITLE);
      reportError(
        new Error(err.message || en["error.workerCrashed"]),
        "transcription-worker"
      );
    };

    // Transfer, not copy: the worker takes ownership of the PCM and `audio` is
    // detached here. Nothing on the main thread reads it afterwards — the
    // waveform draws from the envelope the store built in setAudio — and on a
    // long recording the copy this replaces was hundreds of megabytes held for
    // the length of the run.
    workerRef.current.postMessage(
      { audio, duration, model, language: transcriptLanguage },
      [audio.buffer]
    );
  }, []);

  const transcribeWithWhisperX = useCallback(async (audio: Float32Array) => {
    const store = useEditorStore.getState();
    if (store.source !== "whisperx") {
      store.setError("Select WhisperX Large-v3 to use local Hinglish transcription.");
      return;
    }

    const transcriptLanguage = store.transcriptLanguage;
    cachedAudioForRecovery = { file: store.videoFile, audio };
    cancelTranscription();
    const controller = new AbortController();
    activeWhisperXRequest = controller;
    store.setTranscriptionFailure(null);
    store.setStatus("transcribing");
    store.setPartialText("");
    store.clearPreviewWords();
    store.setProgress({ message: "", value: mapBackendTranscriptionProgress(0) });

    // Live preview: each finished segment the engine reports is shown read-only
    // until the full transcript replaces it. Normalized the same way as the
    // final words below so the text doesn't change when the job completes.
    const applyPreview = (ev: { previewWords?: unknown; previewReset?: unknown }) => {
      if (controller.signal.aborted) return;
      const editor = useEditorStore.getState();
      if (editor.skipTranscription) return;
      if (ev.previewReset === true) editor.clearPreviewWords();
      if (Array.isArray(ev.previewWords) && ev.previewWords.length > 0) {
        editor.appendPreviewWords(
          normalizeHinglishWords(
            ev.previewWords as Parameters<typeof normalizeHinglishWords>[0],
            transcriptLanguage
          ).words
        );
      }
    };

    const stageHistory: Array<{
      stage: TranscriptionStageName;
      durationMs: number;
      status: "ok" | "error";
    }> = [];
    let currentStage: TranscriptionStageName = "audio_preparation";
    let lastSuccessfulStage: TranscriptionStageName | null = null;
    let lastHttpStatus: number | null = null;
    let backendFailureReport: TranscriptionFailureReport | null = null;

    const stageTracker = createStageTracker((entry) => {
      stageHistory.push({
        stage: entry.stage,
        durationMs: entry.durationMs,
        status: entry.status,
      });
      if (entry.status === "ok") {
        lastSuccessfulStage = entry.stage;
      }
      logClientStage(entry);
    });
    stageTracker.start("audio_preparation");
    try {
      const totalSamples = audio.length;
      const durationS = totalSamples / VAD_SAMPLE_RATE;
      const fallbackFrames = energySpeechFrames(audio);
      const wav = encodePcm16Wav(audio, 16000);
      stageTracker.end("audio_preparation", "ok", {
        detail: `samples=${totalSamples} wavBytes=${wav.size}`,
      });
      currentStage = "speech_recognition";

      let payload: {
        words?: Parameters<typeof normalizeHinglishWords>[0];
        speechSegments?: [number, number][];
        error?: string;
        failureReport?: TranscriptionFailureReport;
      } | null = null;

      // Desktop Electron builds use the main-process IPC bridge directly so local
      // Python / whisper.cpp engines work without an HTTP server.
      if (typeof window !== "undefined" && window.rescriptDesktop?.transcription) {
        const wavBytes = new Uint8Array(await wav.arrayBuffer());
        const ipcRes = await window.rescriptDesktop.transcription.transcribeWav(
          wavBytes,
          transcriptLanguage,
          (ev) => {
            store.setProgress({
              message: "",
              value: mapBackendTranscriptionProgress(
                typeof ev.value === "number" ? ev.value : null
              ),
            });
            applyPreview(ev);
          },
          (jobId) => {
            activeDesktopTranscriptionJobId = jobId;
          }
        );
        activeDesktopTranscriptionJobId = null;
        if (!ipcRes.ok) {
          throw new Error(ipcRes.error || "Local transcription failed.");
        }
        payload = ipcRes.result;
      } else {
        const form = new FormData();
        form.append("file", wav, "audio.wav");
        form.append("language", transcriptLanguage);
        const response = await fetch("/api/transcribe", {
          method: "POST",
          headers: {
            Accept: "application/x-ndjson, application/json",
          },
          body: form,
          signal: controller.signal,
        });
        lastHttpStatus = response.status;

        const contentType = response.headers.get("content-type") ?? "";
        if (response.ok && contentType.includes("application/x-ndjson") && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          const readWithStallWatchdog = async () => {
            let timer: ReturnType<typeof setTimeout> | null = null;
            try {
              return await Promise.race([
                reader.read(),
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    controller.abort();
                    reject(new Error("Transcription stream stalled without updates."));
                  }, FRONTEND_STREAM_STALL_MS);
                }),
              ]);
            } finally {
              if (timer !== null) clearTimeout(timer);
            }
          };

          while (true) {
            const { done, value } = await readWithStallWatchdog();
            if (done) break;
            if (controller.signal.aborted || useEditorStore.getState().skipTranscription) {
              await reader.cancel().catch(() => {});
              return;
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              const ev = JSON.parse(trimmed) as {
                type: "progress" | "complete" | "error" | "heartbeat";
                message?: string;
                value?: number | null;
                partial?: string;
                previewWords?: unknown;
                previewReset?: unknown;
                words?: Parameters<typeof normalizeHinglishWords>[0];
                speechSegments?: [number, number][];
                failureReport?: TranscriptionFailureReport;
              };
              if (ev.type === "heartbeat") {
                continue;
              }
              if (ev.type === "progress") {
                store.setProgress({
                  message: "",
                  value: mapBackendTranscriptionProgress(
                    typeof ev.value === "number" ? ev.value : null
                  ),
                });
                applyPreview(ev);
              } else if (ev.type === "error") {
                if (ev.failureReport) backendFailureReport = ev.failureReport;
                throw new Error(
                  ev.failureReport?.message || ev.message || "Local transcription failed."
                );
              } else if (ev.type === "complete") {
                payload = ev;
              }
            }
          }
          if (buffer.trim()) {
            const tail = JSON.parse(buffer.trim()) as {
              type: string;
              message?: string;
              words?: Parameters<typeof normalizeHinglishWords>[0];
              speechSegments?: [number, number][];
              failureReport?: TranscriptionFailureReport;
            };
            if (tail.type === "error") {
              if (tail.failureReport) backendFailureReport = tail.failureReport;
              throw new Error(
                tail.failureReport?.message || tail.message || "Local transcription failed."
              );
            }
            if (tail.type === "complete") {
              payload = tail;
            }
          }
        } else {
          payload = await response.json().catch(() => null);
          if (payload?.failureReport) backendFailureReport = payload.failureReport;
          if (!response.ok) {
            throw new Error(
              payload?.failureReport?.message ||
                payload?.error ||
                `Local transcription request failed (${response.status}).`
            );
          }
        }
      }

      if (controller.signal.aborted || useEditorStore.getState().skipTranscription) return;
      if (!payload || !Array.isArray(payload.words)) {
        currentStage = "backend_response_completion";
        throw new Error("Local transcription returned an invalid transcript response.");
      }
      if (payload.words.length === 0) {
        currentStage = "speech_recognition";
        throw new Error("No words were detected in this recording.");
      }

      currentStage = "transcript_normalization";
      store.setProgress({ message: "", value: 0.97 });
      stageTracker.start("transcript_normalization");
      stageTracker.start("script_conversion");
      const normRes = normalizeHinglishWords(payload.words, transcriptLanguage);
      const normalizedWords = normRes.words;
      stageTracker.end("script_conversion", "ok", {
        detail: `urduToDevanagari=${normRes.changes.filter((c) => c.rule === "urdu-to-devanagari").length}`,
      });
      stageTracker.end("transcript_normalization", "ok", {
        detail: `words=${normalizedWords.length} changes=${normRes.changes.length}`,
      });

      currentStage = "filler_detection";
      store.setProgress({ message: "", value: 0.98 });
      stageTracker.start("filler_detection");
      const speechFrames =
        Array.isArray(payload.speechSegments) && payload.speechSegments.length > 0
          ? speechFramesFromSegments(payload.speechSegments, totalSamples)
          : fallbackFrames;
      const untranscribed = [
        ...findUncoveredSpeechCandidates(normalizedWords, speechFrames, { duration: durationS }),
        // Speech can also hide inside one stretched word, which VAD counts as covered.
        ...findOversizedWordCandidates(normalizedWords),
      ].sort((a, b) => a.start - b.start);
      const prolongations = detectAcousticProlongations(
        audio,
        VAD_SAMPLE_RATE,
        normalizedWords
      );
      const fillerSummary = detectFillerCandidates({
        words: normalizedWords,
        transcriptLanguage,
        untranscribed,
        prolongations,
      });
      stageTracker.end("filler_detection", "ok", {
        detail: `confirmed=${fillerSummary.confirmedActive.length} possible=${fillerSummary.possibleActive.length}`,
      });

      currentStage = "frontend_transcript_import";
      store.setProgress({ message: "", value: 0.99 });
      stageTracker.start("frontend_transcript_import");
      const editor = useEditorStore.getState();
      editor.setWords(normalizedWords);
      editor.setUntranscribedCandidates(untranscribed);
      editor.setProlongationCandidates(prolongations);
      editor.setPartialText("");
      stageTracker.end("frontend_transcript_import", "ok", {
        detail: `importedWords=${normalizedWords.length}`,
      });

      currentStage = "editor_ready";
      stageTracker.start("editor_ready");
      editor.setProgress({ message: "", value: 1 });
      editor.setStatus("ready");
      stageTracker.end("editor_ready", "ok", {
        detail: `status=${useEditorStore.getState().status}`,
      });

      trackEvent("transcription_completed", {
        model: "whisperx",
        language: transcriptLanguage,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error("[HotScript:local-transcription]", err);
      const report: TranscriptionFailureReport = backendFailureReport
        ? {
            ...backendFailureReport,
            httpStatus: backendFailureReport.httpStatus ?? lastHttpStatus,
          }
        : {
            errorId: createErrorId(),
            timestamp: new Date().toISOString(),
            failedStage: currentStage,
            lastSuccessfulStage,
            message: sanitizeDiagnosticText(
              err instanceof Error ? err.message : String(err)
            ),
            httpStatus: lastHttpStatus,
            pythonExitCode: null,
            engine: "local",
            stageHistory,
          };
      const st = useEditorStore.getState();
      st.clearPreviewWords();
      st.setTranscriptionFailure(report);
      st.setError(USER_TRANSCRIPTION_FAILED_TITLE);
      reportError(err, "whisperx-transcription");
    } finally {
      if (activeWhisperXRequest === controller) activeWhisperXRequest = null;
    }
  }, []);

  return { transcribe, transcribeWithWhisperX, cancel: cancelTranscription };
}
