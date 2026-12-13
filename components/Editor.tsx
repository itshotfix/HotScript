"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { useEditorStore } from "@/lib/store";
import { getCutRanges, isWordCutOut } from "@/lib/edits";
import { getFFmpeg, releaseFFmpeg } from "@/lib/ffmpeg";
import { activeMediaEngine, extractAudio } from "@/lib/mediaEngine";
import { VAD_SAMPLE_RATE } from "@/lib/vad";
import { isNetworkError } from "@/lib/network";
import { isElectron } from "@/lib/platform";
import { reportError } from "@/lib/sentry";
import { startSessionReporting } from "@/lib/telemetry";
import {
  isMediaEngineReady,
  useMediaEngineSupport,
} from "@/hooks/useMediaEngineSupport";
import { useDesktopMenu } from "@/hooks/useDesktopMenu";
import { useIsDesktopLayout } from "@/hooks/useIsDesktopLayout";
import { cancelTranscription, useTranscriber } from "@/hooks/useTranscriber";
import { detectMediaKind, MEDIA_ACCEPT } from "@/lib/media";
import TopBar from "./TopBar";
import UploadScreen from "./UploadScreen";
import TranscriptPanel from "./TranscriptPanel";
import MediaPreview from "./MediaPreview";
import Timeline from "./Timeline";
import ExportDialog from "./ExportDialog";
import EditorToolDrawer from "./EditorToolDrawer";
import FeatureTour, { useFirstRunTour } from "./FeatureTour";
import { Download, Redo2, Undo2 } from "lucide-react";
import LogoLoader from "./LogoLoader";
import SettingsMenu from "./SettingsMenu";
import ModelSelector, {
  LanguageSection,
  ModelOption,
  ModelOptionSeparator,
} from "./ModelSelector";
import ImportTranscriptOption from "./ImportTranscriptOption";
import { MODEL_ORDER } from "@/lib/models";
import { isTypingTarget } from "@/lib/keyboard";
import { en } from "@/lib/i18n/messages/en";
import {
  mapExtractionStageProgress,
  USER_TRANSCRIPTION_FAILED_TITLE,
} from "@/lib/transcriptionProgress";
import {
  createErrorId,
  sanitizeDiagnosticText,
} from "@/lib/transcription/diagnostics";
import { useI18n } from "./I18nProvider";

/** How long the desktop mode-change overlay stays up. Matches the macOS
 *  `setBounds(..., animate)` duration plus a small buffer so the layout
 *  underneath isn't revealed mid-resize. */
const WINDOW_MODE_OVERLAY_MS = 380;

/** Preview and transcript split, resizable in both orientations. The preview
 *  leads (left on wide screens, on top when stacked) and the transcript sits
 *  in its own card beside it. Each orientation remembers its own sizes. */
function SplitWorkspace({ orientation }: { orientation: "horizontal" | "vertical" }) {
  const horizontal = orientation === "horizontal";
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    // v2: the Paper layout swapped the panel order and sizes, so older saved
    // sizes would put a half-width preview back.
    id: `editor-workspace-v2-${orientation}`,
    storage: typeof window !== "undefined" ? localStorage : undefined,
  });

  const preview = (
    <Panel
      id="media"
      defaultSize={horizontal ? "28%" : "34vh"}
      minSize={horizontal ? 240 : 140}
      className="flex min-h-0 min-w-0 flex-col"
    >
      <MediaPreview />
    </Panel>
  );
  const transcript = (
    <Panel
      id="transcript"
      defaultSize={horizontal ? "72%" : "66%"}
      minSize={horizontal ? "20%" : 160}
      className="flex min-h-0 min-w-0 flex-col"
    >
      <TranscriptPanel />
    </Panel>
  );
  const separator = (
    <Separator
      // A gutter between the two cards; the hairline only shows on hover / drag.
      className={`group/sep relative flex shrink-0 items-center justify-center outline-none ${horizontal ? "w-3" : "h-3"}`}
    >
      <span
        className={`${horizontal ? "h-10 w-1" : "h-1 w-10"} rounded-full bg-transparent transition-colors group-hover/sep:bg-neutral-300 group-data-[separator=active]/sep:bg-neutral-400 group-data-[separator=focus]/sep:bg-neutral-400 dark:group-hover/sep:bg-neutral-700 dark:group-data-[separator=active]/sep:bg-neutral-600`}
      />
    </Separator>
  );

  return (
    <Group
      orientation={orientation}
      className="min-h-0 flex-1 p-3 sm:p-4"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
      // The hairline divider is too small to hit with a finger; widen the
      // touch target well past its visual size.
      resizeTargetMinimumSize={{ coarse: 32, fine: 10 }}
    >
      {preview}
      {separator}
      {transcript}
    </Group>
  );
}

function EditorWorkspace() {
  const isDesktop = useIsDesktopLayout();
  const mediaKind = useEditorStore((s) => s.mediaKind);
  // Audio has no visual preview — give the transcript the full workspace and
  // mount MediaPreview off-layout so the hidden <audio> element still drives
  // playback / spacebar / timeline controls.
  if (mediaKind === "audio") {
    return (
      <>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-4">
          <TranscriptPanel />
        </div>
        <MediaPreview />
      </>
    );
  }
  // Keyed so crossing the breakpoint remounts the group and restores that
  // orientation's saved layout instead of carrying sizes across.
  return isDesktop ? (
    <SplitWorkspace key="horizontal" orientation="horizontal" />
  ) : (
    <SplitWorkspace key="vertical" orientation="vertical" />
  );
}

export default function Editor() {
  const { t } = useI18n();
  const status = useEditorStore((s) => s.status);
  const videoFile = useEditorStore((s) => s.videoFile);
  const skipTranscription = useEditorStore((s) => s.skipTranscription);
  const loadVideo = useEditorStore((s) => s.loadVideo);
  const { transcribe, transcribeWithWhisperX } = useTranscriber({
    cancelOnUnmount: true,
  });

  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setExportOpen = useEditorStore((s) => s.setExportOpen);

  const [modeTransitioning, setModeTransitioning] = useState(false);
  useFirstRunTour();
  const wasIdle = useRef(status === "idle");

  // File › Open Project… reaches the same picker the upload screen uses, from
  // anywhere in the app.
  const menuInputRef = useRef<HTMLInputElement>(null);
  const engineReady = isMediaEngineReady(useMediaEngineSupport());
  const openFilePicker = useCallback(() => menuInputRef.current?.click(), []);
  useDesktopMenu(openFilePicker, engineReady);

  const startMenuFile = useCallback(
    (file: File) => {
      const { source, pendingTranscript } = useEditorStore.getState();
      if (source === "import") {
        if (!pendingTranscript) {
          alert(t("editor.chooseTranscript"));
          return;
        }
        loadVideo(file, {
          words: pendingTranscript.words,
          speakers: pendingTranscript.speakers,
        });
        return;
      }
      loadVideo(file);
    },
    [loadVideo, t]
  );

  // A file picked before the media engine is known to be usable waits here
  // instead of failing on load.
  const deferredFile = useRef<File | null>(null);
  const startMenuFileRef = useRef(startMenuFile);
  useEffect(() => {
    startMenuFileRef.current = startMenuFile;
  }, [startMenuFile]);
  useEffect(() => {
    if (!engineReady || !deferredFile.current) return;
    const file = deferredFile.current;
    deferredFile.current = null;
    startMenuFileRef.current(file);
  }, [engineReady]);

  const handleMenuFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!detectMediaKind(file)) {
        alert(t("editor.chooseMedia"));
        return;
      }
      if (!engineReady) {
        deferredFile.current = file;
        return;
      }
      startMenuFile(file);
    },
    [engineReady, startMenuFile, t]
  );

  // Daily-active signal: reports the launch, then again on each day rollover so
  // a long-running window doesn't look churned.
  useEffect(() => startSessionReporting(), []);

  // Processing pipeline: load ffmpeg -> extract audio -> (maybe) transcribe.
  // Restored projects already have words; they only need PCM for the waveform.
  const startedFor = useRef<File | null>(null);
  useEffect(() => {
    if (startedFor.current === videoFile) return;
    // The open file changed (new upload, restored project, or closed project):
    // any transcription still running belongs to the previous file.
    if (startedFor.current) cancelTranscription();
    startedFor.current = videoFile;
    if (!videoFile) return;
    const restoreOnly = useEditorStore.getState().skipTranscription;
    // Every await below can outlive the file it started for (the user can close
    // or open another project mid-load). Once a different file is open, stop:
    // its audio, waveform and transcript must not land in that project.
    const stillCurrent = () => useEditorStore.getState().videoFile === videoFile;
    (async () => {
      const s = useEditorStore.getState();
      // A reopened project whose audio summary was saved has everything the
      // waveform and silence tools need: no audio to decode.
      if (restoreOnly && s.audioAnalyzed) {
        s.setStatus("ready");
        s.setProgress({ message: "", value: null });
        return;
      }
      try {
        // The desktop app extracts with native ffmpeg in the main process, so
        // there is no wasm core to load (or to release afterwards).
        if ((await activeMediaEngine()) === "wasm") {
          if (!stillCurrent()) return;
          s.setProgress({ message: "", value: mapExtractionStageProgress(false) });
          await getFFmpeg();
        }
        if (!stillCurrent()) return;
        s.setProgress({ message: "", value: mapExtractionStageProgress(false) });
        const audio = await extractAudio(videoFile, (staging) => {
          if (!stillCurrent()) return;
          s.setProgress({
            message: "",
            value: mapExtractionStageProgress(staging),
          });
        });
        if (!stillCurrent()) {
          // Closed with nothing else open: still hand back ffmpeg's memory.
          // (If another file is open, its own pipeline releases it.)
          if (!useEditorStore.getState().videoFile) await releaseFFmpeg();
          return;
        }
        s.setAudio(audio);
        // ffmpeg's gigabyte is pure overhead from here until the user exports,
        // and holding it through model instantiation is what makes WebKit kill
        // the tab. Export re-initialises it lazily from the HTTP cache. A no-op
        // when nothing was loaded.
        await releaseFFmpeg();
        if (!stillCurrent()) return;
        if (restoreOnly || !audio) {
          s.setStatus("ready");
          s.setProgress({ message: "", value: null });
        } else if (useEditorStore.getState().source === "whisperx") {
          await transcribeWithWhisperX(audio);
        } else {
          transcribe(audio, audio.length / VAD_SAMPLE_RATE);
        }
      } catch (err) {
        // A failure for a file that is no longer open (e.g. its native job was
        // cancelled by closing it) must not show up as an error on the new one.
        if (!stillCurrent()) return;
        console.error("Processing pipeline failed:", err);
        // Same reasoning as the worker's error path: a dropped connection while
        // pulling the media engine is the user's network, not a bug, and
        // "Failed to fetch" tells them nothing about what to do next.
        if (isNetworkError(err)) {
          s.setError(en["error.mediaEngineNetwork"]);
          return;
        }
        reportError(err, "media-pipeline");
        s.setTranscriptionFailure({
          errorId: createErrorId(),
          timestamp: new Date().toISOString(),
          failedStage: "audio_preparation",
          lastSuccessfulStage: null,
          message: sanitizeDiagnosticText(
            err instanceof Error ? err.message : String(err)
          ),
          httpStatus: null,
          pythonExitCode: null,
          engine: "media-engine",
        });
        s.setError(USER_TRANSCRIPTION_FAILED_TITLE);
      }
    })();
  }, [videoFile, skipTranscription, transcribe, transcribeWithWhisperX]);

  // The desktop shell opens as a small upload window and grows once the
  // three-pane editor takes over (and shrinks back on "start over").
  // Cover the swap with a brief overlay so the layout reflow isn't visible
  // while the window animates between sizes.
  useEffect(() => {
    const idle = status === "idle";
    window.rescriptDesktop?.setWindowMode(idle ? "compact" : "expanded");
    if (!isElectron || wasIdle.current === idle) return;
    wasIdle.current = idle;
    setModeTransitioning(true);
    const timer = window.setTimeout(() => setModeTransitioning(false), WINDOW_MODE_OVERLAY_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  // Global shortcuts: space = play/pause, ⌘Z / ⇧⌘Z = undo / redo, S = split,
  // Delete/Backspace = delete selected clip or restore selected cut / cut words.
  // Capture phase so Space is ours before a focused <button> synthesizes a click
  // (which would double-toggle playback and look like the hotkey "didn't work").
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const s = useEditorStore.getState();
      if (e.code === "Space" && s.videoEl && !s.exportOpen) {
        e.preventDefault();
        e.stopPropagation();
        s.togglePlayback();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (
        e.key.toLowerCase() === "s" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        s.status === "ready" &&
        !s.exportOpen
      ) {
        e.preventDefault();
        s.splitAtPlayhead();
      } else if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        s.status === "ready" &&
        !s.exportOpen
      ) {
        // Cut region selected → restore it (also covers cut words clicked on
        // the timeline, which select their cut). Kept words → cut them. Clip
        // selected with no words → delete the clip.
        if (s.selectedCutIndex != null) {
          e.preventDefault();
          e.stopPropagation();
          s.restoreSelectedCut();
          return;
        }
        if (s.selectedWordIds.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
          const selected = s.words.filter((w) => s.selectedWordIds.includes(w.id));
          const allCutOut =
            selected.length > 0 && selected.every((w) => isWordCutOut(w, cuts));
          if (allCutOut) s.restoreWords(s.selectedWordIds);
          else s.deleteWords(s.selectedWordIds);
          s.setSelectedWords([]);
          return;
        }
        if (s.selectedClipIndex != null) {
          e.preventDefault();
          e.stopPropagation();
          s.deleteSelectedClip();
        }
      }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, []);

  // Flush pending autosave when the tab hides or unloads.
  useEffect(() => {
    const flush = () => {
      void import("@/lib/autosave").then((m) => m.flushProjectAutosave());
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-neutral-50 text-neutral-950 dark:bg-neutral-950 dark:text-neutral-100">
      {status === "idle" ? (
        <>
          {isElectron && <TopBar>
            <ModelSelector groupLabel={t("model.transcriptSource")}>
              {MODEL_ORDER.map((id) => (
                <ModelOption key={id} id={id} />
              ))}
              <ModelOptionSeparator />
              <LanguageSection />
              <ModelOptionSeparator />
              <ImportTranscriptOption />
            </ModelSelector>
            <div className="mx-1 h-5 w-px bg-neutral-200 dark:bg-neutral-700" />
            <SettingsMenu />
          </TopBar>}
          <UploadScreen onFile={loadVideo} />
        </>
      ) : (
        <>
          <TopBar>
            <button
              onClick={undo}
              disabled={!canUndo}
              title={t("editor.undo")}
              className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <Undo2 size={16} />
            </button>
            <button
              onClick={redo}
              disabled={!canRedo}
              title={t("editor.redo")}
              className="flex h-8 w-8 items-center justify-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 cursor-pointer disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <Redo2 size={16} />
            </button>
            <div className="mx-1 h-5 w-px bg-neutral-200 dark:bg-neutral-800" />
            <SettingsMenu />
            {/* Primary action last and rightmost, as in macOS toolbars. */}
            <button
              data-tour="export"
              onClick={() => setExportOpen(true)}
              disabled={status !== "ready" && status !== "exporting"}
              className="ml-1.5 flex h-8 items-center gap-1.5 rounded-full bg-neutral-950 px-4 text-[13px] font-medium text-white transition hover:bg-neutral-800 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-50 dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              <Download size={14} />
              {t("editor.export")}
            </button>
          </TopBar>
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <EditorWorkspace />
            </div>
            <EditorToolDrawer />
          </div>
          <Timeline />
          <FeatureTour />
        </>
      )}
      {modeTransitioning && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-neutral-50 dark:bg-neutral-950"
          aria-busy="true"
          aria-live="polite"
        >
          <LogoLoader size={44} />
        </div>
      )}
      {isElectron && (
        // Present in the layout tree (not display:none) so the native menu's
        // click() reliably opens the picker.
        <input
          ref={menuInputRef}
          type="file"
          accept={MEDIA_ACCEPT}
          className="sr-only"
          onChange={(e) => {
            handleMenuFile(e.target.files?.[0]);
            // Allow re-picking the same file after a "start over".
            e.target.value = "";
          }}
        />
      )}
      <ExportDialog />
    </div>
  );
}
