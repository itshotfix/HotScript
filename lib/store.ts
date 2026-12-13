"use client";

import { create } from "zustand";
import type {
  EditSnapshot,
  EditorStatus,
  ManualCut,
  ProgressInfo,
  RemovedFillerRecord,
  SceneBoundary,
  SpeakerInfo,
  TimeRange,
  Word,
} from "./types";
import {
  addManualCut,
  applyWordBounds,
  canSplitAt,
  carrySceneBoundaries,
  cutRangeAt,
  deleteWordsCoveredBy,
  getClipSegments,
  getCutRanges,
  getKeepRanges,
  PLAYHEAD_EPSILON_S,
  restoreRangesResult,
  shrinkManualCuts,
  trimEdgeResult,
} from "./edits";
import type { UntranscribedSpeechCandidate } from "./disfluencies";
import {
  applySpeedToAll,
  DEFAULT_SPEED_SETTINGS,
  sanitizeSpeedSettings,
  setRangeSpeed,
  type SpeedSettings,
} from "./speed";
import {
  applyRegeneration as applyRegenerationToWords,
  revertRegeneration as revertRegenerationInWords,
  sanitizeRegenerations,
  type RegenerateTarget,
  type Regeneration,
} from "./regenerate";
import {
  addCustomFillerWithStatus,
  createCustomFillerEntry,
  customFillerLanguageForTranscript,
  detectExpressionScript,
  normalizeCustomExpression,
  removeCustomFiller,
  restoreCustomFillerEntry,
  type CustomFillerEntry,
  type CustomFillerLanguage,
  type FillerMatchScope,
} from "./customFillers";
import type { ScriptNote } from "./notes";
import type { TranscriptionFailureReport } from "./transcription/diagnostics";
import {
  detectFillerCandidates,
  type FillerCandidate,
  type FillerCategory,
} from "./fillers";
import type { LocalAiProposal } from "./localAiFillers";
import type { ProlongationCandidate } from "./prolongations";
import { isModelId } from "./models";
import {
  defaultTranscriptSource,
  isTranscriptSource,
  loadSourcePreference,
  saveSourcePreference,
  type TranscriptSource,
} from "./source";
import { trackEvent } from "./telemetry";
import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
  loadTranscriptLanguagePreference,
  saveTranscriptLanguagePreference,
  type TranscriptLanguage,
} from "./languages";
import { en } from "@/lib/i18n/messages/en";
import { detectMediaKind, setVideoFrameRate, type MediaKind } from "./media";
import { buildWaveformPeaks, type WaveformPeaks } from "./waveform";
import { buildAudioFrames, withAcousticFillers, type AudioFrames } from "./audioGaps";
import { VAD_SAMPLE_RATE } from "./vad";
import { isDevanagariWord, otherScriptText } from "./loanwords";
import {
  deleteProject,
  fileFromProject,
  getProject,
} from "./projects";
import {
  cancelNativeJobs,
  discardNativeExport,
  releaseNativeMedia,
  setSourceHint,
} from "./nativeMedia";
import {
  addSpeaker as addSpeakerEntry,
  findSpeakerByName,
  moveSpeakerBoundary,
  reassignWords,
  removeSpeaker as removeSpeakerEntry,
  renameSpeaker as renameSpeakerEntry,
  replaceSpeaker as replaceSpeakerEntry,
  speakersFromWords,
} from "./speakers";

export type EditorToolPanel = "duplicates";

/**
 * A finished media export. The web build holds it as a Blob URL; the desktop
 * app's native engine leaves it as a file in the main process's temp dir until
 * the user saves it (`savedName` once they have).
 */
export type ExportResult =
  | { kind: "blob"; url: string }
  | { kind: "file"; outputId: string; size: number; savedName?: string };

/** Whether two results refer to the same underlying URL / rendered file. */
function sameExportResource(a: ExportResult, b: ExportResult): boolean {
  if (a.kind === "blob") return b.kind === "blob" && a.url === b.url;
  return b.kind === "file" && a.outputId === b.outputId;
}

/** Free whatever an export result holds onto. */
function disposeExportResult(result: ExportResult | null): void {
  if (!result) return;
  if (result.kind === "blob") URL.revokeObjectURL(result.url);
  else discardNativeExport(result.outputId);
}

/**
 * Leaving a file behind: stop its native jobs, drop its render and hand back
 * its registration (deleting the staged copy, if one was made).
 */
function releaseMediaResources(file: File | null, result: ExportResult | null): void {
  cancelNativeJobs();
  disposeExportResult(result);
  releaseNativeMedia(file);
}

interface PendingTranscript {
  name: string;
  words: Word[];
  speakers?: SpeakerInfo[];
}

interface EditorState {
  // Media
  videoFile: File | null;
  mediaUrl: string | null;
  /** Whether the loaded file is video or audio-only. */
  mediaKind: MediaKind | null;
  duration: number;
  /**
   * Min/max envelope of the media's audio track, for the timeline waveform.
   *
   * The decoded PCM itself is deliberately not kept: it is hundreds of
   * megabytes on a long recording and the worker takes ownership of it (see
   * useTranscriber). Null when the file has no audio track.
   */
  waveform: WaveformPeaks | null;
  /**
   * 10 ms level / zero-crossing summary of the audio (see lib/audioGaps), for
   * audio-aware silence, breath and short-filler detection. Saved once with
   * the project (lib/projects ProjectAnalysis), so reopening it can skip
   * decoding the audio again.
   */
  audioFrames: AudioFrames | null;
  /** Whether the media has an audio track at all. */
  hasAudio: boolean;
  /**
   * True once waveform, audioFrames and hasAudio describe the open file: its
   * audio was decoded, or a reopened project brought back its saved summary.
   */
  audioAnalyzed: boolean;
  /** Transcript source selected on the upload screen (speech model or import). */
  source: TranscriptSource;
  /** Language hint sent to Whisper when transcribing (Parakeet auto-detects). */
  transcriptLanguage: TranscriptLanguage;
  /**
   * Caption file parsed on the upload screen when source is "import".
   * Cleared when switching back to a speech model or after media loads.
   */
  pendingTranscript: PendingTranscript | null;
  /** IndexedDB project id when this session is persisted; null for a fresh upload mid-pipeline. */
  projectId: string | null;
  /**
   * When true, Editor extracts audio for the waveform but skips ASR
   * (restored projects / imported transcripts already have words).
   */
  skipTranscription: boolean;

  // Pipeline status
  status: EditorStatus;
  progress: ProgressInfo;
  /** Streaming partial transcript text while transcribing. */
  partialText: string;
  /**
   * Read-only words shown while a local engine is still transcribing (one
   * finished segment at a time). Display-only: never edited, saved or used
   * for cuts; the finished transcript replaces them through setWords.
   */
  previewWords: Word[];
  error: string | null;
  /** Developer-readable sanitized diagnostic report for the most recent transcription failure. */
  lastTranscriptionFailure: TranscriptionFailureReport | null;

  // Transcript / edits
  words: Word[];
  /** Named speakers in the project (ids match Word.speaker). */
  speakers: SpeakerInfo[];
  /** Uncovered speech regions detected on WhisperX runs for user review. */
  untranscribedCandidates: UntranscribedSpeechCandidate[];
  /** Acoustic prolongation / intra-word hesitation candidates. */
  prolongationCandidates: ProlongationCandidate[];
  /** Optional local AI contextual proposals. */
  aiFillerProposals: LocalAiProposal[];
  /** Project-only learned filler rules. */
  projectFillerRules: CustomFillerEntry[];
  /** Preserved backward-compatible project notes (loaded & autosaved without data loss). */
  scriptNotes: ScriptNote[];
  /** Ownership metadata for removed confirmed/possible filler batches. */
  removedFillerRecords: RemovedFillerRecord[];
  /** Word IDs removed by the latest Duplicate Takes bulk removal (for one-click restore). */
  removedDuplicateWordIds: number[];
  /** Incremented when personal or project filler preferences change. */
  fillerPrefsVersion: number;
  /** Review candidate keys the user explicitly rejected. */
  dismissedReviewKeys: string[];
  /** Duplicate take group IDs explicitly ignored in this project. */
  ignoredDuplicateGroupIds: string[];
  /** Currently open contextual tool panel in the unified workspace drawer. */
  activeToolPanel: EditorToolPanel | null;
  /** Whether the Duplicate Takes review drawer/panel is open. */
  duplicatePanelOpen: boolean;
  manualCuts: ManualCut[];
  sceneBoundaries: SceneBoundary[];
  /** Per-clip and whole-video playback speed (original-media time regions). */
  speed: SpeedSettings;
  /** Regenerate Speech (Beta): lines whose audio was replaced by a cloned voice. */
  regenerations: Regeneration[];
  showDeleted: boolean;
  past: EditSnapshot[];
  future: EditSnapshot[];
  /** Selected timeline clip index, or null. */
  selectedClipIndex: number | null;
  /**
   * Selected cut-range index (from `getCutRanges`), or null.
   * Used to restore a deleted clip / silence section from the timeline.
   */
  selectedCutIndex: number | null;
  /**
   * Words selected in the transcript or the timeline wordbar. Shared so both
   * views highlight the same selection and the same shortcuts apply.
   */
  selectedWordIds: number[];
  nextManualCutId: number;
  nextBoundaryId: number;
  /**
   * When true, subsequent edit mutations coalesce into the undo entry
   * created by `beginGesture` (one undo step per drag).
   */
  gestureActive: boolean;

  // Playback (mirrored from the <video>/<audio> element for UI rendering)
  currentTime: number;
  playing: boolean;
  videoEl: HTMLMediaElement | null;

  // Export
  exportResult: ExportResult | null;
  exportOpen: boolean;

  // Actions
  /** Load media for editing. Pass `words` to skip Whisper and use that transcript. */
  loadVideo: (
    file: File,
    options?: { words?: Word[]; speakers?: SpeakerInfo[] }
  ) => void;
  /** Restore a saved project from IndexedDB (no re-transcription). */
  openProject: (id: string) => Promise<void>;
  /** Delete a saved project; if it is the active one, resets to the home screen. */
  removeProject: (id: string) => Promise<void>;
  setSource: (s: TranscriptSource) => void;
  setTranscriptLanguage: (language: TranscriptLanguage) => void;
  setPendingTranscript: (t: PendingTranscript | null) => void;
  setDuration: (d: number) => void;
  /**
   * Hand the decoded PCM to the store. Only the waveform envelope is retained;
   * the caller keeps ownership of the buffer itself (and transfers it to the
   * transcription worker).
   */
  setAudio: (a: Float32Array | null) => void;
  setStatus: (s: EditorStatus) => void;
  setProgress: (p: ProgressInfo) => void;
  setPartialText: (t: string) => void;
  /** Append one finished segment's words to the live preview (ids are renumbered). */
  appendPreviewWords: (words: Word[]) => void;
  clearPreviewWords: () => void;
  setError: (message: string) => void;
  setTranscriptionFailure: (report: TranscriptionFailureReport | null) => void;
  setWords: (words: Word[], speakers?: SpeakerInfo[]) => void;
  setUntranscribedCandidates: (candidates: UntranscribedSpeechCandidate[]) => void;
  setProlongationCandidates: (candidates: ProlongationCandidate[]) => void;
  setAiFillerProposals: (proposals: LocalAiProposal[]) => void;
  addProjectFillerRule: (entry: CustomFillerEntry) => void;
  updateProjectFillerRule: (
    id: string,
    patch: Partial<
      Pick<
        CustomFillerEntry,
        "expression" | "language" | "scope" | "note" | "enabled"
      >
    >
  ) => CustomFillerEntry | null;
  removeProjectFillerRule: (id: string) => void;
  bumpFillerPrefsVersion: () => void;
  dismissReviewCandidates: (keys: string[]) => void;
  setActiveToolPanel: (panel: EditorToolPanel | null) => void;
  setDuplicatePanelOpen: (open: boolean) => void;
  ignoreDuplicateGroup: (groupId: string) => void;
  restoreDuplicateGroup: (groupId: string) => void;
  /** Batch-remove user-confirmed duplicate take wordIds in a single atomic undo step. */
  removeDuplicateTakeBatch: (wordIds: number[]) => number;
  /** Restore wordIds removed by the latest Duplicate Takes bulk removal in one undo step. */
  restoreDuplicateTakeBatch: () => number;
  removeFillerCandidates: (candidates: FillerCandidate[]) => {
    removedWords: number;
    removedGaps: number;
  };
  restoreFillerCategory: (category: FillerCategory) => {
    restoredWords: number;
    restoredGaps: number;
  };
  teachFillerCandidate: (input: {
    expression: string;
    scope: FillerMatchScope;
    language?: CustomFillerLanguage;
    note?: string;
  }) => CustomFillerEntry;
  addTranscriptCustomFiller: (input: {
    expression: string;
    language?: CustomFillerLanguage;
  }) => { entry: CustomFillerEntry; created: boolean };
  /**
   * Replace the current transcript with an imported one (keeps media).
   * Used when the user brings their own SRT/VTT/JSON instead of Whisper.
   */
  importWords: (words: Word[], speakers?: SpeakerInfo[]) => void;
  /** Rename a speaker everywhere it appears. */
  renameSpeaker: (id: number, name: string) => void;
  /** Create a new speaker; returns its id (or -1 if unchanged). */
  addSpeaker: (name?: string) => number;
  /** Reassign selected / listed words to a speaker (creating the speaker if needed). */
  reassignWordsToSpeaker: (ids: number[], toSpeaker: number) => void;
  /**
   * Change who speaks a turn. Pass `toSpeaker: "new"` to create a speaker.
   * Optional `name` renames/creates with that label.
   */
  changeTurnSpeaker: (
    wordIds: number[],
    toSpeaker: number | "new",
    name?: string
  ) => void;
  /** Move a turn's start to `targetWordId` (boundary with the previous turn). */
  moveSpeakerLabel: (turnStartWordId: number, targetWordId: number) => void;
  /** Merge all of `fromId` into `toId` across the project. */
  replaceSpeakerInProject: (fromId: number, toId: number) => void;
  /** Remove a speaker; their turns join the speaker above in the script. */
  removeSpeakerFromProject: (id: number) => void;
  deleteWords: (ids: number[]) => void;
  restoreWords: (ids: number[]) => void;
  /**
   * Switch words between Devanagari and Latin script (Alt+click). With one id
   * the word flips. With several, every word goes to the script the clicked
   * word (`anchorId`) flips to, so a whole selection reads one way. Undoable.
   */
  toggleWordScript: (ids: number[], anchorId?: number) => void;
  /** Cut arbitrary time ranges (e.g. detected silences) as manual cuts. */
  cutRanges: (ranges: TimeRange[]) => void;
  /** Restore arbitrary cut ranges (manual cuts + covered deleted words). */
  restoreRanges: (ranges: TimeRange[]) => void;
  /** Cut the currently selected timeline clip out of the edited media. */
  deleteSelectedClip: () => boolean;
  /** Restore the currently selected cut range (deleted clip / silence). */
  restoreSelectedCut: () => boolean;
  /** Replace the selected (contiguous) words with corrected text. */
  correctWords: (ids: number[], text: string) => void;
  /** Nudge a word's start/end on the timeline (may steal time from neighbors). */
  adjustWordBounds: (id: number, start: number, end: number) => void;
  /** Insert a scene boundary at the playhead. */
  splitAtPlayhead: () => boolean;
  /** Remove a scene boundary by id (join adjacent clips). */
  removeSceneBoundary: (id: number) => void;
  /**
   * Move one edge of a kept region from `from` to `to` (original-media times).
   * `edge` names the side that stays kept ("in" = the clip to the right of the
   * edge, "out" = the clip to the left), which is what decides whether the move
   * cuts or reclaims. Edges are addressed by time, not clip index, because a
   * trim can merge or split clips mid-drag and renumber them.
   */
  trimEdge: (edge: "in" | "out", from: number, to: number) => void;
  setSelectedClipIndex: (index: number | null) => void;
  setSelectedCutIndex: (index: number | null) => void;
  setSelectedWords: (ids: number[]) => void;
  /** Start a drag gesture so subsequent edits share one undo entry. */
  beginGesture: () => void;
  /** End the current drag gesture. */
  endGesture: () => void;
  undo: () => void;
  redo: () => void;
  toggleShowDeleted: () => void;
  setCurrentTime: (t: number) => void;
  seekTo: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setVideoEl: (el: HTMLMediaElement | null) => void;
  /** Play/pause, skipping out of cut ranges and restarting from the start if parked at the end. */
  togglePlayback: () => void;
  /** Replace the current export result, freeing the previous one. */
  setExportResult: (result: ExportResult | null) => void;
  setExportOpen: (open: boolean) => void;
  reset: () => void;
  /** Set the speed of original-media range [start, end) (one clip). One undo step. */
  setRangeSpeed: (start: number, end: number, speed: number) => void;
  /** "Apply to all clips": one speed for the whole video. One undo step. */
  setSpeedForAll: (speed: number) => void;
  /** Keep the voice's pitch when playing faster or slower. One undo step. */
  setMaintainPitch: (on: boolean) => void;
  /**
   * Regenerate Speech: replace the target's words and audio with a generated
   * line. One undo step.
   */
  applyRegeneration: (
    target: Pick<RegenerateTarget, "from" | "to" | "replaces">,
    regen: Omit<Regeneration, "originalWords">,
    speechSeconds: number
  ) => void;
  /** Put the original recording back for one regenerated line. One undo step. */
  revertRegeneration: (regenId: string) => void;
}

function bumpAutosave() {
  // Dynamic import avoids a circular dependency with lib/autosave.ts.
  void import("./autosave").then((m) => m.scheduleProjectAutosave());
}

/**
 * How many undo steps to keep.
 *
 * Snapshots share structure with the live state, but every edit replaces the
 * words array wholesale, so each entry pins a distinct copy — on an hour-long
 * transcript that is a few megabytes per step. Unbounded, a long editing
 * session grows without limit and never gives any of it back. A hundred steps
 * is far more than anyone walks back through interactively.
 */
const MAX_UNDO_STEPS = 100;

/** Append to the undo stack, dropping the oldest entries past the cap. */
function pushHistory(past: EditSnapshot[], entry: EditSnapshot): EditSnapshot[] {
  const next = [...past, entry];
  return next.length > MAX_UNDO_STEPS ? next.slice(next.length - MAX_UNDO_STEPS) : next;
}

function snapshotOf(s: {
  words: Word[];
  speakers: SpeakerInfo[];
  manualCuts: ManualCut[];
  sceneBoundaries: SceneBoundary[];
  removedFillerRecords: RemovedFillerRecord[];
  removedDuplicateWordIds?: number[];
  speed?: SpeedSettings;
  regenerations?: Regeneration[];
}): EditSnapshot {
  return {
    words: s.words,
    speakers: s.speakers,
    manualCuts: s.manualCuts,
    sceneBoundaries: s.sceneBoundaries,
    removedFillerRecords: s.removedFillerRecords,
    removedDuplicateWordIds: s.removedDuplicateWordIds ?? [],
    speed: s.speed ?? DEFAULT_SPEED_SETTINGS,
    regenerations: s.regenerations ?? [],
  };
}

function snapshotsEqual(a: EditSnapshot, b: EditSnapshot): boolean {
  return (
    a.words === b.words &&
    a.speakers === b.speakers &&
    a.manualCuts === b.manualCuts &&
    a.sceneBoundaries === b.sceneBoundaries &&
    a.removedFillerRecords === b.removedFillerRecords &&
    a.speed === b.speed &&
    a.regenerations === b.regenerations
  );
}

function maxId(items: Array<{ id: number }>, fallback = 1): number {
  return items.reduce((m, x) => Math.max(m, x.id), fallback - 1) + 1;
}

function pushEdit(
  get: () => EditorState,
  set: (
    partial:
      | Partial<EditorState>
      | ((s: EditorState) => Partial<EditorState>)
  ) => void,
  next: Partial<
    Pick<
      EditorState,
      | "words"
      | "speakers"
      | "manualCuts"
      | "sceneBoundaries"
      | "removedFillerRecords"
      | "removedDuplicateWordIds"
      | "speed"
      | "regenerations"
      | "selectedClipIndex"
      | "selectedCutIndex"
      | "selectedWordIds"
      | "nextManualCutId"
      | "nextBoundaryId"
    >
  >
) {
  const s = get();
  if (s.gestureActive) {
    // Coalesce into the snapshot already pushed by beginGesture.
    set({ future: [], ...next });
  } else {
    set({
      past: pushHistory(s.past, snapshotOf(s)),
      future: [],
      ...next,
    });
  }
  bumpAutosave();
}

export const useEditorStore = create<EditorState>((set, get) => ({
  videoFile: null,
  mediaUrl: null,
  mediaKind: null,
  duration: 0,
  waveform: null,
  audioFrames: null,
  hasAudio: false,
  audioAnalyzed: false,
  source: defaultTranscriptSource(),
  transcriptLanguage: DEFAULT_TRANSCRIPT_LANGUAGE,
  pendingTranscript: null,
  projectId: null,
  skipTranscription: false,

  status: "idle",
  progress: { message: "", value: null },
  partialText: "",
  previewWords: [],
  error: null,
  lastTranscriptionFailure: null,

  words: [],
  speakers: [],
  untranscribedCandidates: [],
  prolongationCandidates: [],
  aiFillerProposals: [],
  projectFillerRules: [],
  scriptNotes: [],
  removedFillerRecords: [],
  removedDuplicateWordIds: [],
  fillerPrefsVersion: 0,
  dismissedReviewKeys: [],
  ignoredDuplicateGroupIds: [],
  activeToolPanel: null,
  duplicatePanelOpen: false,
  manualCuts: [],
  sceneBoundaries: [],
  speed: DEFAULT_SPEED_SETTINGS,
  regenerations: [],
  showDeleted: true,
  past: [],
  future: [],
  selectedClipIndex: null,
  selectedCutIndex: null,
  selectedWordIds: [],
  nextManualCutId: 1,
  nextBoundaryId: 1,
  gestureActive: false,

  currentTime: 0,
  playing: false,
  videoEl: null,

  exportResult: null,
  exportOpen: false,

  loadVideo: (file, options) => {
    const kind = detectMediaKind(file);
    if (!kind) return;
    const imported = options?.words;
    if (imported && imported.length === 0) return;
    const prev = get().mediaUrl;
    if (prev) URL.revokeObjectURL(prev);
    const prevFile = get().videoFile;
    releaseMediaResources(prevFile === file ? null : prevFile, get().exportResult);
    const current = get().source;
    const speakers = imported
      ? speakersFromWords(imported, options?.speakers ?? [])
      : [];
    set({
      videoFile: file,
      mediaUrl: URL.createObjectURL(file),
      mediaKind: kind,
      projectId: null,
      skipTranscription: Boolean(imported),
      source: imported ? "import" : current === "whisperx" ? "whisperx" : isModelId(current) ? current : "base",
      pendingTranscript: null,
      status: "preparing",
      progress: {
        message: imported
          ? en["progress.loadingMedia"]
          : en["progress.loadingMediaEngine"],
        value: null,
      },
      words: imported ? imported : [],
      speakers,
      untranscribedCandidates: [],
      prolongationCandidates: [],
      aiFillerProposals: [],
      projectFillerRules: [],
      scriptNotes: [],
      removedFillerRecords: [],
      removedDuplicateWordIds: [],
      dismissedReviewKeys: [],
      ignoredDuplicateGroupIds: [],
      activeToolPanel: null,
      duplicatePanelOpen: false,
      manualCuts: [],
      sceneBoundaries: [],
      speed: DEFAULT_SPEED_SETTINGS,
      regenerations: [],
      past: [],
      future: [],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      nextManualCutId: 1,
      nextBoundaryId: 1,
      gestureActive: false,
      partialText: "",
      previewWords: [],
      error: null,
      currentTime: 0,
      exportResult: null,
      waveform: null,
      audioFrames: null,
      hasAudio: false,
      audioAnalyzed: false,
      duration: 0,
    });
    // Funnel step between opening the app and getting a transcript. `kind` and
    // `source` are fixed vocabulary — nothing derived from the file itself.
    trackEvent("project_created", {
      kind,
      source: imported ? "import" : "asr",
    });
  },

  openProject: async (id) => {
    const record = await getProject(id);
    if (!record) throw new Error(en["error.projectMissing"]);
    const file = fileFromProject(record);
    const analysis = record.analysis;
    if (analysis?.frameRate) setVideoFrameRate(file, analysis.frameRate);
    // The bytes come back from IndexedDB, but the desktop engine would rather
    // read the original off disk than copy them out again — if it's unchanged.
    if (record.sourcePath && record.sourceSize === record.media.size) {
      setSourceHint(file, {
        path: record.sourcePath,
        size: record.sourceSize,
        mtime: record.sourceMtime ?? 0,
      });
    }
    const prev = get().mediaUrl;
    if (prev) URL.revokeObjectURL(prev);
    releaseMediaResources(get().videoFile, get().exportResult);
    const manualCuts = record.manualCuts ?? [];
    const sceneBoundaries = record.sceneBoundaries ?? [];
    const speakers = speakersFromWords(record.words, record.speakers ?? []);
    set({
      videoFile: file,
      mediaUrl: URL.createObjectURL(file),
      mediaKind: record.mediaKind,
      duration: record.duration,
      source: isTranscriptSource(record.source) ? record.source : "base",
      transcriptLanguage: isTranscriptLanguage(record.transcriptLanguage)
        ? record.transcriptLanguage
        : DEFAULT_TRANSCRIPT_LANGUAGE,
      projectId: record.id,
      skipTranscription: true,
      pendingTranscript: null,
      status: "preparing",
      progress: { message: en["progress.loadingMediaEngine"], value: null },
      words: record.words,
      speakers,
      untranscribedCandidates: record.untranscribedCandidates ?? [],
      prolongationCandidates: record.prolongationCandidates ?? [],
      aiFillerProposals: [],
      projectFillerRules: record.projectFillerRules ?? [],
      scriptNotes: record.scriptNotes ?? [],
      removedFillerRecords: record.removedFillerRecords ?? [],
      dismissedReviewKeys: record.dismissedReviewKeys ?? [],
      ignoredDuplicateGroupIds: record.ignoredDuplicateGroupIds ?? [],
      removedDuplicateWordIds: record.removedDuplicateWordIds ?? [],
      activeToolPanel: null,
      duplicatePanelOpen: false,
      manualCuts,
      sceneBoundaries,
      speed: sanitizeSpeedSettings(record.speed),
      regenerations: sanitizeRegenerations(record.regenerations),
      showDeleted: record.showDeleted,
      past: [],
      future: [],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      nextManualCutId: maxId(manualCuts, 1),
      nextBoundaryId: maxId(sceneBoundaries, 1),
      partialText: "",
      previewWords: [],
      error: null,
      currentTime: 0,
      playing: false,
      exportResult: null,
      exportOpen: false,
      // A saved audio summary stands in for decoding the audio again (the
      // Editor pipeline skips extraction when audioAnalyzed is already true).
      waveform: analysis?.waveform ?? null,
      audioFrames: analysis?.audioFrames ?? null,
      hasAudio: analysis?.hasAudio ?? false,
      audioAnalyzed: Boolean(analysis),
    });
  },

  removeProject: async (id) => {
    await deleteProject(id);
    if (get().projectId === id) {
      get().reset();
    }
  },

  setSource: (source) => {
    if (source === "import") {
      set({ source });
    } else {
      saveSourcePreference(source);
      set({ source, pendingTranscript: null });
    }
  },
  setTranscriptLanguage: (transcriptLanguage) => {
    saveTranscriptLanguagePreference(transcriptLanguage);
    set({ transcriptLanguage });
  },
  setPendingTranscript: (pendingTranscript) => set({ pendingTranscript }),
  setDuration: (duration) => {
    set({ duration });
    if (get().status === "ready") bumpAutosave();
  },
  setAudio: (audio) =>
    set({
      waveform: audio && audio.length > 0 ? buildWaveformPeaks(audio) : null,
      audioFrames: audio && audio.length > 0 ? buildAudioFrames(audio, VAD_SAMPLE_RATE) : null,
      hasAudio: audio !== null,
      audioAnalyzed: true,
    }),
  setStatus: (status) => {
    set({ status });
    if (status === "ready") bumpAutosave();
  },
  setProgress: (progress) => set({ progress }),
  setPartialText: (partialText) => set({ partialText }),
  appendPreviewWords: (words) =>
    set((s) => {
      if (words.length === 0) return {};
      const base = s.previewWords.length;
      return {
        previewWords: s.previewWords.concat(
          words.map((w, i) => ({ ...w, id: base + i, deleted: false }))
        ),
      };
    }),
  clearPreviewWords: () =>
    set((s) => (s.previewWords.length === 0 ? {} : { previewWords: [] })),
  setError: (message) => set({ status: "error", error: message }),
  setTranscriptionFailure: (lastTranscriptionFailure) =>
    set({ lastTranscriptionFailure }),
  setWords: (words, speakers) => {
    set({
      words,
      speakers: speakersFromWords(words, speakers ?? []),
      untranscribedCandidates: [],
      prolongationCandidates: [],
      aiFillerProposals: [],
      removedFillerRecords: [],
      removedDuplicateWordIds: [],
      dismissedReviewKeys: [],
      ignoredDuplicateGroupIds: [],
      manualCuts: [],
      regenerations: [],
      sceneBoundaries: [],
      past: [],
      future: [],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      lastTranscriptionFailure: null,
      previewWords: [],
    });
    if (get().status === "ready") bumpAutosave();
  },
  setUntranscribedCandidates: (untranscribedCandidates) =>
    set({ untranscribedCandidates }),
  setProlongationCandidates: (prolongationCandidates) =>
    set({ prolongationCandidates }),
  setAiFillerProposals: (aiFillerProposals) => set({ aiFillerProposals }),
  addProjectFillerRule: (entry) => {
    const existing = get().projectFillerRules;
    const dup = existing.find(
      (r) => r.normalized === entry.normalized && r.scope === entry.scope
    );
    if (dup) {
      if (entry.note && entry.note !== dup.note) {
        get().updateProjectFillerRule(dup.id, { note: entry.note, enabled: true });
      }
      return;
    }
    set((s) => ({
      projectFillerRules: [entry, ...s.projectFillerRules],
      fillerPrefsVersion: s.fillerPrefsVersion + 1,
    }));
    bumpAutosave();
  },
  updateProjectFillerRule: (id, patch) => {
    const existing = get().projectFillerRules;
    let updated: CustomFillerEntry | null = null;
    const next = existing.map((r) => {
      if (r.id !== id) return r;
      const expr =
        patch.expression !== undefined ? patch.expression.trim() : r.expression;
      const { normalized, kind } = normalizeCustomExpression(expr);
      if (!normalized) return r;
      updated = {
        ...r,
        ...patch,
        expression: expr,
        normalized,
        kind,
        script: detectExpressionScript(expr),
      };
      return updated;
    });
    if (!updated) return null;
    set((s) => ({
      projectFillerRules: next,
      fillerPrefsVersion: s.fillerPrefsVersion + 1,
    }));
    bumpAutosave();
    return updated;
  },
  removeProjectFillerRule: (id) => {
    set((s) => ({
      projectFillerRules: s.projectFillerRules.filter((r) => r.id !== id),
      fillerPrefsVersion: s.fillerPrefsVersion + 1,
    }));
    bumpAutosave();
  },
  bumpFillerPrefsVersion: () =>
    set((s) => ({ fillerPrefsVersion: s.fillerPrefsVersion + 1 })),
  dismissReviewCandidates: (keys) => {
    if (keys.length === 0) return;
    const existing = new Set(get().dismissedReviewKeys);
    for (const k of keys) existing.add(k);
    set({ dismissedReviewKeys: Array.from(existing) });
    bumpAutosave();
  },
  setActiveToolPanel: (activeToolPanel) =>
    set({
      activeToolPanel,
      duplicatePanelOpen: activeToolPanel === "duplicates",
    }),
  setDuplicatePanelOpen: (open) =>
    set((s) => ({
      duplicatePanelOpen: open,
      activeToolPanel: open
        ? "duplicates"
        : s.activeToolPanel === "duplicates"
          ? null
          : s.activeToolPanel,
    })),
  ignoreDuplicateGroup: (groupId) => {
    const existing = get().ignoredDuplicateGroupIds;
    if (existing.includes(groupId)) return;
    set({ ignoredDuplicateGroupIds: [...existing, groupId] });
    bumpAutosave();
  },
  restoreDuplicateGroup: (groupId) => {
    const existing = get().ignoredDuplicateGroupIds;
    if (!existing.includes(groupId)) return;
    set({
      ignoredDuplicateGroupIds: existing.filter((id) => id !== groupId),
    });
    bumpAutosave();
  },
  removeDuplicateTakeBatch: (wordIds) => {
    if (wordIds.length === 0) return 0;
    const { words, removedDuplicateWordIds } = get();
    const idSet = new Set(wordIds);
    const newlyDeletedIds: number[] = [];
    const nextWords = words.map((w) => {
      if (idSet.has(w.id) && !w.deleted) {
        newlyDeletedIds.push(w.id);
        return { ...w, deleted: true };
      }
      return w;
    });
    if (newlyDeletedIds.length === 0) return 0;
    const mergedIds = Array.from(
      new Set([...removedDuplicateWordIds, ...newlyDeletedIds])
    );
    pushEdit(get, set, {
      words: nextWords,
      removedDuplicateWordIds: mergedIds,
      selectedCutIndex: null,
      selectedWordIds: [],
    });
    return newlyDeletedIds.length;
  },
  restoreDuplicateTakeBatch: () => {
    const { words, removedDuplicateWordIds } = get();
    if (removedDuplicateWordIds.length === 0) return 0;
    const restoreSet = new Set(removedDuplicateWordIds);
    let restoredCount = 0;
    const nextWords = words.map((w) => {
      if (restoreSet.has(w.id) && w.deleted) {
        restoredCount++;
        return { ...w, deleted: false };
      }
      return w;
    });
    if (restoredCount === 0) {
      set({ removedDuplicateWordIds: [] });
      return 0;
    }
    pushEdit(get, set, {
      words: nextWords,
      removedDuplicateWordIds: [],
      selectedCutIndex: null,
      selectedWordIds: [],
    });
    return restoredCount;
  },
  removeFillerCandidates: (candidates) => {
    if (candidates.length === 0) return { removedWords: 0, removedGaps: 0 };
    const s = get();
    const activeWordSet = new Set<number>();
    const gapRanges: TimeRange[] = [];
    const newRecords: RemovedFillerRecord[] = [];

    for (const c of candidates) {
      if (c.wordIds.length > 0) {
        let anyUncut = false;
        for (const id of c.wordIds) {
          const w = s.words.find((item) => item.id === id);
          if (w && !w.deleted) {
            activeWordSet.add(id);
            anyUncut = true;
          }
        }
        if (anyUncut) {
          newRecords.push({
            id: c.id,
            category: c.category,
            source: c.source,
            wordIds: [...c.wordIds],
            start: c.start,
            end: c.end,
            text: c.text,
          });
        }
      } else if (c.end - c.start > 1e-4) {
        gapRanges.push({ start: c.start, end: c.end });
        newRecords.push({
          id: c.id,
          category: c.category,
          source: c.source,
          wordIds: [],
          start: c.start,
          end: c.end,
          text: c.text,
        });
      }
    }

    if (newRecords.length === 0) return { removedWords: 0, removedGaps: 0 };

    let nextWords =
      activeWordSet.size > 0
        ? s.words.map((w) =>
            activeWordSet.has(w.id) && !w.deleted ? { ...w, deleted: true } : w
          )
        : s.words;
    let manualCuts = s.manualCuts;
    let nextManualCutId = s.nextManualCutId;
    for (const r of gapRanges) {
      const added = addManualCut(manualCuts, r.start, r.end, nextManualCutId);
      manualCuts = added.cuts;
      nextManualCutId = added.nextId;
      nextWords = deleteWordsCoveredBy(nextWords, r.start, r.end);
    }

    const existingIds = new Set(s.removedFillerRecords.map((r) => r.id));
    const mergedRecords = [
      ...s.removedFillerRecords,
      ...newRecords.filter((r) => !existingIds.has(r.id)),
    ];

    pushEdit(get, set, {
      words: nextWords,
      manualCuts,
      nextManualCutId,
      removedFillerRecords: mergedRecords,
      selectedClipIndex: null,
      selectedCutIndex: null,
    });
    return {
      removedWords: activeWordSet.size,
      removedGaps: gapRanges.length,
    };
  },
  restoreFillerCategory: (category) => {
    const s = get();
    const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
    const detection = detectFillerCandidates({
      words: s.words,
      transcriptLanguage: s.transcriptLanguage,
      projectRules: s.projectFillerRules,
      untranscribed: withAcousticFillers(s.words, s.duration, s.audioFrames, s.untranscribedCandidates),
      prolongations: s.prolongationCandidates,
      aiProposals: s.aiFillerProposals,
      cuts,
      dismissedKeys: s.dismissedReviewKeys,
      removedRecords: s.removedFillerRecords,
    });
    const recordsToRestore =
      category === "confirmed"
        ? detection.confirmedRemovedRecords
        : detection.possibleRemovedRecords;
    if (recordsToRestore.length === 0) {
      return { restoredWords: 0, restoredGaps: 0 };
    }

    const wordIdsToRestore = new Set<number>();
    const gapRangesToRestore: TimeRange[] = [];
    const restoredRecordIds = new Set<string>();

    for (const rec of recordsToRestore) {
      restoredRecordIds.add(rec.id);
      if (rec.wordIds.length > 0) {
        for (const id of rec.wordIds) wordIdsToRestore.add(id);
      } else if (rec.end - rec.start > 1e-4) {
        gapRangesToRestore.push({ start: rec.start, end: rec.end });
      }
    }

    let nextWords = s.words;
    let manualCuts = s.manualCuts;
    let nextManualCutId = s.nextManualCutId;

    if (gapRangesToRestore.length > 0) {
      const gapRes = restoreRangesResult(
        nextWords,
        manualCuts,
        gapRangesToRestore,
        nextManualCutId
      );
      if (gapRes) {
        nextWords = gapRes.words;
        manualCuts = gapRes.manualCuts;
        nextManualCutId = gapRes.nextCutId;
      }
    }

    let restoredWordCount = 0;
    if (wordIdsToRestore.size > 0) {
      for (const w of nextWords) {
        if (!wordIdsToRestore.has(w.id)) continue;
        if (w.deleted) restoredWordCount++;
        const shrunk = shrinkManualCuts(
          manualCuts,
          w.start,
          w.end,
          nextManualCutId
        );
        manualCuts = shrunk.cuts;
        nextManualCutId = shrunk.nextId;
      }
      nextWords = nextWords.map((w) =>
        wordIdsToRestore.has(w.id) ? { ...w, deleted: false } : w
      );
    }

    const nextRecords = s.removedFillerRecords.filter(
      (r) => !restoredRecordIds.has(r.id)
    );

    pushEdit(get, set, {
      words: nextWords,
      manualCuts,
      nextManualCutId,
      removedFillerRecords: nextRecords,
      selectedClipIndex: null,
      selectedCutIndex: null,
    });
    return {
      restoredWords: restoredWordCount,
      restoredGaps: gapRangesToRestore.length,
    };
  },
  teachFillerCandidate: ({ expression, scope, language, note }) => {
    const s = get();
    const resolvedLang: CustomFillerLanguage =
      language ??
      customFillerLanguageForTranscript(s.transcriptLanguage) ??
      "hinglish";
    if (scope === "project") {
      const entry = createCustomFillerEntry({
        expression,
        language: resolvedLang,
        scope: "project",
        source: "learned",
        note,
      });
      const existed = s.projectFillerRules.some(
        (r) => r.normalized === entry.normalized && r.scope === "project"
      );
      get().addProjectFillerRule(entry);
      if (!existed) {
        set((curr) => ({
          past: pushHistory(curr.past, {
            words: curr.words,
            speakers: curr.speakers,
            manualCuts: curr.manualCuts,
            sceneBoundaries: curr.sceneBoundaries,
            removedFillerRecords: curr.removedFillerRecords,
            addedCustomFiller: entry,
          }),
          future: [],
        }));
      }
      return entry;
    }
    const { entry, created } = addCustomFillerWithStatus({
      expression,
      language: resolvedLang,
      scope,
      source: "learned",
      note,
    });
    set((curr) => ({
      fillerPrefsVersion: curr.fillerPrefsVersion + 1,
      ...(created
        ? {
            past: pushHistory(curr.past, {
              words: curr.words,
              speakers: curr.speakers,
              manualCuts: curr.manualCuts,
              sceneBoundaries: curr.sceneBoundaries,
              removedFillerRecords: curr.removedFillerRecords,
              addedCustomFiller: entry,
            }),
            future: [],
          }
        : {}),
    }));
    return entry;
  },
  addTranscriptCustomFiller: ({ expression, language }) => {
    const s = get();
    const resolvedLang: CustomFillerLanguage =
      language ??
      customFillerLanguageForTranscript(s.transcriptLanguage) ??
      "hinglish";
    const { entry, created } = addCustomFillerWithStatus({
      expression,
      language: resolvedLang,
      scope: resolvedLang,
      source: "learned",
    });
    set((curr) => ({
      fillerPrefsVersion: curr.fillerPrefsVersion + 1,
      ...(created
        ? {
            past: pushHistory(curr.past, {
              words: curr.words,
              speakers: curr.speakers,
              manualCuts: curr.manualCuts,
              sceneBoundaries: curr.sceneBoundaries,
              removedFillerRecords: curr.removedFillerRecords,
              addedCustomFiller: entry,
            }),
            future: [],
          }
        : {}),
    }));
    return { entry, created };
  },
  importWords: (words, speakers) => {
    if (words.length === 0) return;
    const { status } = get();
    if (
      status !== "ready" &&
      status !== "error" &&
      status !== "transcribing"
    ) {
      return;
    }
    // Stop Whisper if it was still running.
    void import("@/hooks/useTranscriber").then((m) => m.cancelTranscription());
    set({
      words,
      speakers: speakersFromWords(words, speakers ?? []),
      untranscribedCandidates: [],
      prolongationCandidates: [],
      aiFillerProposals: [],
      removedFillerRecords: [],
      removedDuplicateWordIds: [],
      dismissedReviewKeys: [],
      ignoredDuplicateGroupIds: [],
      manualCuts: [],
      regenerations: [],
      sceneBoundaries: [],
      past: [],
      future: [],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      partialText: "",
      previewWords: [],
      error: null,
      status: "ready",
      progress: { message: "", value: null },
      skipTranscription: true,
      source: "import",
    });
    bumpAutosave();
  },

  renameSpeaker: (id, name) => {
    const { speakers, words } = get();
    const next = renameSpeakerEntry(speakers, id, name);
    if (next === speakers) return;
    pushEdit(get, set, {
      speakers: speakersFromWords(words, next),
    });
  },

  addSpeaker: (name) => {
    const { speakers } = get();
    const trimmed = name?.trim();
    if (trimmed) {
      const existing = findSpeakerByName(speakers, trimmed);
      if (existing) return existing.id;
    }
    const { speakers: next, id } = addSpeakerEntry(speakers, name);
    pushEdit(get, set, { speakers: next });
    return id;
  },

  reassignWordsToSpeaker: (ids, toSpeaker) => {
    if (ids.length === 0) return;
    const s = get();
    const words = reassignWords(s.words, ids, toSpeaker);
    if (words === s.words) return;
    const speakers = speakersFromWords(words, s.speakers);
    pushEdit(get, set, { words, speakers });
  },

  changeTurnSpeaker: (wordIds, toSpeaker, name) => {
    if (wordIds.length === 0) return;
    const s = get();
    let speakers = s.speakers;
    let targetId: number;
    if (toSpeaker === "new") {
      const added = addSpeakerEntry(speakers, name);
      speakers = added.speakers;
      targetId = added.id;
    } else {
      targetId = toSpeaker;
      if (name && name.trim()) {
        speakers = renameSpeakerEntry(speakers, targetId, name);
      } else if (!speakers.some((sp) => sp.id === targetId)) {
        speakers = speakersFromWords(
          s.words,
          [...speakers, { id: targetId, name: `Speaker ${targetId + 1}` }]
        );
      }
    }
    const words = reassignWords(s.words, wordIds, targetId);
    if (words === s.words && speakers === s.speakers) return;
    pushEdit(get, set, {
      words,
      speakers: speakersFromWords(words, speakers),
    });
  },

  moveSpeakerLabel: (turnStartWordId, targetWordId) => {
    const { words } = get();
    const next = moveSpeakerBoundary(words, turnStartWordId, targetWordId);
    if (!next) return;
    pushEdit(get, set, { words: next });
  },

  replaceSpeakerInProject: (fromId, toId) => {
    const s = get();
    const result = replaceSpeakerEntry(s.words, s.speakers, fromId, toId);
    if (!result) return;
    pushEdit(get, set, {
      words: result.words,
      speakers: speakersFromWords(result.words, result.speakers),
    });
  },

  removeSpeakerFromProject: (id) => {
    const s = get();
    const result = removeSpeakerEntry(s.words, s.speakers, id);
    if (!result) return;
    pushEdit(get, set, {
      words: result.words,
      speakers: speakersFromWords(result.words, result.speakers),
    });
  },

  deleteWords: (ids) => {
    if (ids.length === 0) return;
    const { words, removedDuplicateWordIds } = get();
    const idSet = new Set(ids);
    const filteredRemovedDupIds = removedDuplicateWordIds.filter(
      (id) => !idSet.has(id)
    );
    pushEdit(get, set, {
      words: words.map((w) =>
        idSet.has(w.id) && !w.deleted ? { ...w, deleted: true } : w
      ),
      ...(filteredRemovedDupIds.length !== removedDuplicateWordIds.length
        ? { removedDuplicateWordIds: filteredRemovedDupIds }
        : {}),
      selectedCutIndex: null,
    });
  },
  cutRanges: (ranges) => {
    const usable = ranges.filter((r) => r.end - r.start > 1e-4);
    if (usable.length === 0) return;
    const s = get();
    let words = s.words;
    let manualCuts = s.manualCuts;
    let nextManualCutId = s.nextManualCutId;
    for (const r of usable) {
      const added = addManualCut(manualCuts, r.start, r.end, nextManualCutId);
      manualCuts = added.cuts;
      nextManualCutId = added.nextId;
      words = deleteWordsCoveredBy(words, r.start, r.end);
    }
    pushEdit(get, set, {
      words,
      manualCuts,
      nextManualCutId,
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
    });
  },
  restoreRanges: (ranges) => {
    const s = get();
    const result = restoreRangesResult(
      s.words,
      s.manualCuts,
      ranges,
      s.nextManualCutId
    );
    if (!result) return;
    pushEdit(get, set, {
      words: result.words,
      manualCuts: result.manualCuts,
      nextManualCutId: result.nextCutId,
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
    });
  },
  deleteSelectedClip: () => {
    const s = get();
    if (s.selectedClipIndex == null || s.duration <= 0) return false;
    const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
    const clips = getClipSegments(
      getKeepRanges(cuts, s.duration),
      s.sceneBoundaries
    );
    const clip = clips.find((c) => c.index === s.selectedClipIndex);
    if (!clip || clip.end - clip.start <= 1e-4) return false;
    get().cutRanges([{ start: clip.start, end: clip.end }]);
    return true;
  },
  restoreSelectedCut: () => {
    const s = get();
    if (s.selectedCutIndex == null || s.duration <= 0) return false;
    const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
    const cut = cuts[s.selectedCutIndex];
    if (!cut || cut.end - cut.start <= 1e-4) return false;
    get().restoreRanges([{ start: cut.start, end: cut.end }]);
    return true;
  },
  toggleWordScript: (ids, anchorId) => {
    const { words } = get();
    const idSet = new Set(ids);
    if (idSet.size === 0) return;
    const anchor = words.find((w) => w.id === (anchorId ?? ids[0]));
    if (!anchor) return;
    const toDevanagari = !isDevanagariWord(anchor.text);
    let changed = false;
    const next = words.map((w) => {
      if (!idSet.has(w.id)) return w;
      if (idSet.size > 1 && isDevanagariWord(w.text) === toDevanagari) return w;
      const other = otherScriptText(w);
      if (!other || other === w.text) return w;
      changed = true;
      return { ...w, text: other, altText: w.text };
    });
    if (!changed) return;
    pushEdit(get, set, { words: next });
  },

  restoreWords: (ids) => {
    if (ids.length === 0) return;
    const s = get();
    const idSet = new Set(ids);
    const restored = s.words.filter((w) => idSet.has(w.id));
    if (restored.length === 0) return;

    // Pull manual cuts off the restored words so transcript restore also
    // brings the audio back (trim-created cuts would otherwise remain).
    let manualCuts = s.manualCuts;
    let nextManualCutId = s.nextManualCutId;
    for (const w of restored) {
      const shrunk = shrinkManualCuts(
        manualCuts,
        w.start,
        w.end,
        nextManualCutId
      );
      manualCuts = shrunk.cuts;
      nextManualCutId = shrunk.nextId;
    }

    const words = s.words.map((w) =>
      idSet.has(w.id) ? { ...w, deleted: false } : w
    );
    // A restored word is no longer a removed duplicate: if it is cut again
    // later by other means it shows as an ordinary deletion.
    const removedDuplicateWordIds = s.removedDuplicateWordIds.filter(
      (id) => !idSet.has(id)
    );

    pushEdit(get, set, {
      words,
      manualCuts,
      nextManualCutId,
      selectedCutIndex: null,
      ...(removedDuplicateWordIds.length !== s.removedDuplicateWordIds.length
        ? { removedDuplicateWordIds }
        : {}),
    });
  },
  correctWords: (ids, text) => {
    const { words } = get();
    const tokens = text.split(/\s+/).filter(Boolean);
    if (ids.length === 0 || tokens.length === 0) return;
    const idSet = new Set(ids);
    const indices = words.reduce<number[]>((acc, w, i) => {
      if (idSet.has(w.id)) acc.push(i);
      return acc;
    }, []);
    if (indices.length === 0) return;
    // Replace the whole contiguous slice covered by the selection.
    const from = indices[0];
    const to = indices[indices.length - 1];
    const selected = words.slice(from, to + 1);
    if (selected.map((w) => w.text).join(" ") === tokens.join(" ")) return;

    // Distribute the original time span across the new words in proportion
    // to their character length.
    const spanStart = selected[0].start;
    const spanEnd = selected[selected.length - 1].end;
    const span = Math.max(0.02, spanEnd - spanStart);
    const totalChars = tokens.reduce((acc, t) => acc + t.length, 0);
    let nextId = words.reduce((m, w) => Math.max(m, w.id), 0) + 1;
    let cursor = spanStart;
    const replacement: Word[] = tokens.map((t) => {
      const dur = (span * t.length) / totalChars;
      const word: Word = {
        id: nextId++,
        text: t,
        start: cursor,
        end: Math.min(spanEnd, cursor + dur),
        speaker: selected[0].speaker,
        // A correction implies the words are wanted, unless the whole
        // selection was already cut.
        deleted: selected.every((w) => w.deleted),
      };
      cursor = word.end;
      return word;
    });
    replacement[replacement.length - 1].end = spanEnd;

    pushEdit(get, set, {
      words: [...words.slice(0, from), ...replacement, ...words.slice(to + 1)],
      // The corrected span is new words with new ids; nothing to stay selected.
      selectedWordIds: [],
    });
  },

  adjustWordBounds: (id, start, end) => {
    const { words, duration } = get();
    const next = applyWordBounds(words, id, start, end, duration);
    if (!next) return;
    pushEdit(get, set, { words: next });
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = s.currentTime;
    const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
    if (!canSplitAt(t, s.duration, cuts, s.sceneBoundaries)) return false;
    const id = s.nextBoundaryId;
    pushEdit(get, set, {
      sceneBoundaries: [...s.sceneBoundaries, { id, time: t }].sort(
        (a, b) => a.time - b.time
      ),
      nextBoundaryId: id + 1,
    });
    return true;
  },

  removeSceneBoundary: (id) => {
    const { sceneBoundaries } = get();
    if (!sceneBoundaries.some((b) => b.id === id)) return;
    pushEdit(get, set, {
      sceneBoundaries: sceneBoundaries.filter((b) => b.id !== id),
      selectedClipIndex: null,
      selectedCutIndex: null,
    });
  },

  trimEdge: (edge, from, to) => {
    const s = get();
    const result = trimEdgeResult(
      s.words,
      s.manualCuts,
      edge,
      from,
      to,
      s.nextManualCutId
    );
    if (!result) return;

    // A split point sitting on the dragged edge *is* that edge — it has to move
    // with it, or the span the drag reclaims becomes an orphan clip.
    const sceneBoundaries = carrySceneBoundaries(s.sceneBoundaries, from, to);

    // Clip indices shift whenever a trim merges or splits keep ranges, so
    // re-find the clip that owns the moved edge instead of keeping an index.
    const clips = getClipSegments(
      getKeepRanges(
        getCutRanges(result.words, s.duration, result.manualCuts),
        s.duration
      ),
      sceneBoundaries
    );
    const owner =
      clips.find((c) => Math.abs((edge === "in" ? c.start : c.end) - to) < 1e-3) ??
      clips.find((c) => to >= c.start && to <= c.end);

    pushEdit(get, set, {
      words: result.words,
      manualCuts: result.manualCuts,
      sceneBoundaries,
      nextManualCutId: result.nextCutId,
      selectedClipIndex: owner?.index ?? s.selectedClipIndex,
      selectedCutIndex: null,
    });
  },

  setSelectedClipIndex: (selectedClipIndex) =>
    set({
      selectedClipIndex,
      ...(selectedClipIndex != null ? { selectedCutIndex: null } : {}),
    }),

  setSelectedCutIndex: (selectedCutIndex) =>
    set({
      selectedCutIndex,
      ...(selectedCutIndex != null ? { selectedClipIndex: null } : {}),
    }),

  setSelectedWords: (selectedWordIds) =>
    set({
      selectedWordIds,
      // A fresh word selection from the transcript supersedes a prior cut pick.
      // Timeline cut-word clicks re-select the cut afterward.
      ...(selectedWordIds.length > 0 ? { selectedCutIndex: null } : {}),
    }),

  beginGesture: () => {
    const s = get();
    if (s.gestureActive) return;
    set({
      gestureActive: true,
      past: pushHistory(s.past, snapshotOf(s)),
      future: [],
    });
  },
  endGesture: () => {
    const s = get();
    if (!s.gestureActive) return;
    const last = s.past[s.past.length - 1];
    if (last && snapshotsEqual(last, snapshotOf(s))) {
      // No net change — drop the empty undo entry.
      set({ gestureActive: false, past: s.past.slice(0, -1) });
    } else {
      set({ gestureActive: false });
      bumpAutosave();
    }
  },

  undo: () => {
    const {
      past,
      future,
      words,
      speakers,
      manualCuts,
      sceneBoundaries,
      removedFillerRecords,
      projectFillerRules,
      fillerPrefsVersion,
    } = get();
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    let nextProjectRules = projectFillerRules;
    let nextFillerPrefsVersion = fillerPrefsVersion;
    if (prev.addedCustomFiller) {
      if (prev.addedCustomFiller.scope === "project") {
        nextProjectRules = projectFillerRules.filter(
          (r) => r.id !== prev.addedCustomFiller!.id
        );
      } else {
        removeCustomFiller(prev.addedCustomFiller.id);
      }
      nextFillerPrefsVersion += 1;
    }
    set({
      words: prev.words,
      speakers: prev.speakers,
      manualCuts: prev.manualCuts,
      sceneBoundaries: prev.sceneBoundaries,
      removedFillerRecords: prev.removedFillerRecords ?? [],
      removedDuplicateWordIds: prev.removedDuplicateWordIds ?? [],
      speed: prev.speed ?? DEFAULT_SPEED_SETTINGS,
      regenerations: prev.regenerations ?? [],
      projectFillerRules: nextProjectRules,
      fillerPrefsVersion: nextFillerPrefsVersion,
      past: past.slice(0, -1),
      future: [
        {
          words,
          speakers,
          manualCuts,
          sceneBoundaries,
          removedFillerRecords,
          removedDuplicateWordIds: get().removedDuplicateWordIds,
          speed: get().speed,
          regenerations: get().regenerations,
          ...(prev.addedCustomFiller
            ? { addedCustomFiller: prev.addedCustomFiller }
            : {}),
        },
        ...future,
      ],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      gestureActive: false,
    });
    bumpAutosave();
  },
  redo: () => {
    const {
      past,
      future,
      words,
      speakers,
      manualCuts,
      sceneBoundaries,
      removedFillerRecords,
      projectFillerRules,
      fillerPrefsVersion,
    } = get();
    if (future.length === 0) return;
    const next = future[0];
    let nextProjectRules = projectFillerRules;
    let nextFillerPrefsVersion = fillerPrefsVersion;
    if (next.addedCustomFiller) {
      if (next.addedCustomFiller.scope === "project") {
        if (!projectFillerRules.some((r) => r.id === next.addedCustomFiller!.id)) {
          nextProjectRules = [next.addedCustomFiller, ...projectFillerRules];
        }
      } else {
        restoreCustomFillerEntry(next.addedCustomFiller);
      }
      nextFillerPrefsVersion += 1;
    }
    set({
      words: next.words,
      speakers: next.speakers,
      manualCuts: next.manualCuts,
      sceneBoundaries: next.sceneBoundaries,
      removedFillerRecords: next.removedFillerRecords ?? [],
      removedDuplicateWordIds: next.removedDuplicateWordIds ?? [],
      speed: next.speed ?? DEFAULT_SPEED_SETTINGS,
      regenerations: next.regenerations ?? [],
      projectFillerRules: nextProjectRules,
      fillerPrefsVersion: nextFillerPrefsVersion,
      future: future.slice(1),
      past: pushHistory(past, {
        words,
        speakers,
        manualCuts,
        sceneBoundaries,
        removedFillerRecords,
        removedDuplicateWordIds: get().removedDuplicateWordIds,
        speed: get().speed,
        regenerations: get().regenerations,
        ...(next.addedCustomFiller
          ? { addedCustomFiller: next.addedCustomFiller }
          : {}),
      }),
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      gestureActive: false,
    });
    bumpAutosave();
  },
  toggleShowDeleted: () => {
    set((s) => ({ showDeleted: !s.showDeleted }));
    bumpAutosave();
  },

  setCurrentTime: (currentTime) => set({ currentTime }),
  seekTo: (time) => {
    const media = get().videoEl;
    if (media) media.currentTime = time;
    set({ currentTime: time });
  },
  setPlaying: (playing) => set({ playing }),
  setVideoEl: (videoEl) => set({ videoEl }),
  togglePlayback: () => {
    const s = get();
    const media = s.videoEl;
    if (!media) return;
    if (media.paused) {
      const cuts = getCutRanges(s.words, s.duration, s.manualCuts);
      const cut = cutRangeAt(media.currentTime, cuts);
      if (cut) media.currentTime = cut.end + PLAYHEAD_EPSILON_S;
      if (media.currentTime >= media.duration - 0.05) media.currentTime = 0;
      void media.play();
    } else {
      media.pause();
    }
  },
  setExportResult: (exportResult) => {
    const prev = get().exportResult;
    // Updating a result (e.g. recording where it was saved) keeps its file.
    if (prev && !(exportResult && sameExportResource(prev, exportResult))) {
      disposeExportResult(prev);
    }
    set({ exportResult });
  },
  setExportOpen: (exportOpen) => set({ exportOpen }),

  setRangeSpeed: (start, end, speed) => {
    const current = get().speed;
    const next = setRangeSpeed(current, start, end, speed);
    if (next === current) return;
    pushEdit(get, set, { speed: next });
  },
  setSpeedForAll: (speed) => {
    pushEdit(get, set, { speed: applySpeedToAll(get().speed, speed) });
  },
  setMaintainPitch: (on) => {
    const current = get().speed;
    if (current.maintainPitch === on) return;
    pushEdit(get, set, { speed: { ...current, maintainPitch: on } });
  },

  applyRegeneration: (target, regen, speechSeconds) => {
    const { words, regenerations } = get();
    const next = applyRegenerationToWords(words, regenerations, target, regen, speechSeconds);
    pushEdit(get, set, { ...next, selectedWordIds: [] });
  },
  revertRegeneration: (regenId) => {
    const { words, regenerations } = get();
    const next = revertRegenerationInWords(words, regenerations, regenId);
    if (!next) return;
    pushEdit(get, set, { ...next, selectedWordIds: [] });
  },

  reset: () => {
    const { mediaUrl, videoFile, exportResult } = get();
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    releaseMediaResources(videoFile, exportResult);
    set({
      videoFile: null,
      mediaUrl: null,
      mediaKind: null,
      duration: 0,
      waveform: null,
      audioFrames: null,
      hasAudio: false,
      audioAnalyzed: false,
      source: loadSourcePreference(),
      transcriptLanguage: loadTranscriptLanguagePreference(),
      pendingTranscript: null,
      projectId: null,
      skipTranscription: false,
      status: "idle",
      progress: { message: "", value: null },
      partialText: "",
      previewWords: [],
      error: null,
      words: [],
      speakers: [],
      untranscribedCandidates: [],
      prolongationCandidates: [],
      aiFillerProposals: [],
      projectFillerRules: [],
      scriptNotes: [],
      removedFillerRecords: [],
      removedDuplicateWordIds: [],
      dismissedReviewKeys: [],
      ignoredDuplicateGroupIds: [],
      activeToolPanel: null,
      duplicatePanelOpen: false,
      manualCuts: [],
      sceneBoundaries: [],
      speed: DEFAULT_SPEED_SETTINGS,
      regenerations: [],
      past: [],
      future: [],
      selectedClipIndex: null,
      selectedCutIndex: null,
      selectedWordIds: [],
      nextManualCutId: 1,
      nextBoundaryId: 1,
      gestureActive: false,
      currentTime: 0,
      playing: false,
      exportResult: null,
      exportOpen: false,
    });
  },
}));

/** Apply the stored source preference after mount (avoids SSR/localStorage mismatch). */
export function hydrateModelPreference() {
  const stored = loadSourcePreference();
  const current = useEditorStore.getState().source;
  // Don't clobber an in-progress import selection.
  if (current === "import" || stored === current) return;
  useEditorStore.setState({ source: stored });
}

/** Apply the stored transcript language after mount (avoids SSR/localStorage mismatch). */
export function hydrateTranscriptLanguagePreference() {
  const stored = loadTranscriptLanguagePreference();
  if (stored !== useEditorStore.getState().transcriptLanguage) {
    useEditorStore.setState({ transcriptLanguage: stored });
  }
}

// DevTools / Playwright: inspect and drive the editor store from the console.
if (typeof window !== "undefined" && process.env.NODE_ENV === "development") {
  (window as unknown as { __rescriptStore?: typeof useEditorStore }).__rescriptStore =
    useEditorStore;
}
