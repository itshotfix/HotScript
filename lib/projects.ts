/**
 * IndexedDB persistence for Rescript projects.
 *
 * Stores the original media blob + transcript words so a refresh can restore
 * the editor without re-uploading or re-transcribing. Caps at MAX_PROJECTS
 * (oldest by updatedAt are pruned).
 *
 * The media lives in its own store, written once per project. Autosave runs
 * after every edit, and IndexedDB copies a Blob's bytes on every put — even a
 * Blob it handed out itself — so keeping the media on the project row rewrote
 * the whole video each time (0.3–0.5 s per 300 MB). Rows saved before version
 * 2 still carry `media`; their next save moves it across once.
 */

import type { SpeedSettings } from "./speed";
import type { Regeneration } from "./regenerate";
import { isTranscriptSource, type TranscriptSource } from "./source";
import type { TranscriptLanguage } from "./languages";
import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
} from "./languages";
import type { MediaKind } from "./media";
import type { UntranscribedSpeechCandidate } from "./disfluencies";
import type { CustomFillerEntry } from "./customFillers";
import type { ScriptNote } from "./notes";
import type { ProlongationCandidate } from "./prolongations";
import type { WaveformPeaks } from "./waveform";
import type { AudioFrames } from "./audioGaps";
import type { FrameRate } from "./exportArgs";
import type {
  ManualCut,
  RemovedFillerRecord,
  SceneBoundary,
  SpeakerInfo,
  Word,
} from "./types";

const DB_NAME = "rescript-projects";
const DB_VERSION = 3;
const STORE = "projects";
/** `{ id, media }` keyed by project id; written once, when a project is first saved. */
const MEDIA_STORE = "media";
/** `{ id, analysis }` keyed by project id; written once, like the media. */
const ANALYSIS_STORE = "analysis";

/**
 * Bump when buildWaveformPeaks or buildAudioFrames changes what it computes:
 * a saved analysis from another version is ignored and the audio extracted
 * again.
 */
export const ANALYSIS_VERSION = 1;

/**
 * What a project's audio was summarised into: everything a reopened project
 * needs from its audio. With it, reopening skips extracting the audio again.
 */
export interface ProjectAnalysis {
  version: number;
  /** False when the media has no audio track (waveform and frames are null). */
  hasAudio: boolean;
  waveform: WaveformPeaks | null;
  audioFrames: AudioFrames | null;
  /** The video's frame rate, which ffmpeg reports while extracting audio. */
  frameRate: FrameRate | null;
}
export const MAX_PROJECTS = 10;

export interface ProjectMeta {
  id: string;
  name: string;
  mediaKind: MediaKind;
  duration: number;
  source: TranscriptSource;
  transcriptLanguage: TranscriptLanguage;
  updatedAt: number;
  createdAt: number;
}

/** Read source from a stored row; older saves used `model`. */
function projectSource(row: {
  source?: unknown;
  model?: unknown;
}): TranscriptSource {
  const raw = row.source ?? row.model;
  return isTranscriptSource(raw) ? raw : "base";
}

export interface ProjectRecord extends ProjectMeta {
  words: Word[];
  showDeleted: boolean;
  /** Blade/trim cuts not owned by deleted words (optional for older saves). */
  manualCuts?: ManualCut[];
  /** Scene split points in original media time (optional for older saves). */
  sceneBoundaries?: SceneBoundary[];
  /** Named speakers (optional for older saves — derived from words when missing). */
  speakers?: SpeakerInfo[];
  /** Category-owned removed filler records for safe one-click restore. */
  removedFillerRecords?: RemovedFillerRecord[];
  /** Project-only learned filler rules. */
  projectFillerRules?: CustomFillerEntry[];
  /** Project-only personal script notes (including word/timestamp attachments). */
  scriptNotes?: ScriptNote[];
  /** Uncovered WhisperX speech intervals flagged for review. */
  untranscribedCandidates?: UntranscribedSpeechCandidate[];
  /** Acoustic prolongation candidates flagged for review. */
  prolongationCandidates?: ProlongationCandidate[];
  /** Candidate IDs explicitly kept / dismissed by the user in this project. */
  dismissedReviewKeys?: string[];
  /** Duplicate take group IDs explicitly ignored by the user in this project. */
  ignoredDuplicateGroupIds?: string[];
  /** Word IDs removed by Duplicate Takes, so "Restore duplicates" survives reopening. */
  removedDuplicateWordIds?: number[];
  /** Per-clip / whole-video speed (optional for older saves: 1×). */
  speed?: SpeedSettings;
  /** Regenerate Speech lines, with their audio (optional for older saves). */
  regenerations?: Regeneration[];
  /** Original media bytes. */
  media: Blob;
  /** The saved audio summary, when one of this ANALYSIS_VERSION exists. */
  analysis?: ProjectAnalysis;
  /** MIME type used when reconstructing a File. */
  mediaType: string;
  /**
   * Desktop only: where the original media was on disk when last saved, so the
   * native engine can read it there instead of copying `media` back out. Only
   * trusted while size and mtime still match.
   */
  sourcePath?: string;
  sourceSize?: number;
  sourceMtime?: number;
}

/** A row of the projects store: `media` only on rows saved before version 2. */
type StoredProject = Omit<ProjectRecord, "media" | "analysis"> & {
  media?: Blob;
  model?: unknown;
};

interface StoredMedia {
  id: string;
  media: Blob;
}

interface StoredAnalysis {
  id: string;
  analysis: ProjectAnalysis;
}

export type ProjectWrite = Omit<ProjectRecord, "id" | "createdAt" | "updatedAt" | "analysis"> & {
  /** Saved once per project; later saves leave the stored one as it is. */
  analysis?: ProjectAnalysis | null;
  id?: string;
  createdAt?: number;
};

// One shared connection for the page. Opening (and closing) a fresh one per
// call churned connections — every autosave paid an open handshake, and DevTools
// lists the database once per open, which looks like duplicate stores.
let dbPromise: Promise<IDBDatabase> | null = null;
let liveDb: IDBDatabase | null = null;

/** Drop the cached handle so the next call reopens. */
function forgetDb(db: IDBDatabase) {
  if (liveDb !== db) return;
  liveDb = null;
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(ANALYSIS_STORE)) {
        db.createObjectStore(ANALYSIS_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      liveDb = db;
      // A held-open connection blocks another tab's upgrade, and the browser can
      // force-close it when reclaiming storage — invalidate the cache for both.
      db.onversionchange = () => {
        db.close();
        forgetDb(db);
      };
      db.onclose = () => forgetDb(db);
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open projects DB."));
    };
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

/** List projects newest-first (metadata only — no media/words payloads). */
export async function listProjects(): Promise<ProjectMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const store = tx.objectStore(STORE);
  const rows = await idbReq(store.getAll() as IDBRequest<StoredProject[]>);
  await txDone(tx);
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      mediaKind: r.mediaKind,
      duration: r.duration,
      source: projectSource(r),
      transcriptLanguage: isTranscriptLanguage(r.transcriptLanguage)
        ? r.transcriptLanguage
        : DEFAULT_TRANSCRIPT_LANGUAGE,
      updatedAt: r.updatedAt,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<ProjectRecord | null> {
  const db = await openDb();
  const tx = db.transaction([STORE, MEDIA_STORE, ANALYSIS_STORE], "readonly");
  const row = await idbReq(
    tx.objectStore(STORE).get(id) as IDBRequest<StoredProject | undefined>
  );
  const stored = row?.media
    ? undefined
    : await idbReq(
        tx.objectStore(MEDIA_STORE).get(id) as IDBRequest<StoredMedia | undefined>
      );
  const saved = row
    ? await idbReq(
        tx.objectStore(ANALYSIS_STORE).get(id) as IDBRequest<StoredAnalysis | undefined>
      )
    : undefined;
  await txDone(tx);
  const media = row?.media ?? stored?.media;
  if (!row || !media) return null;
  const analysis =
    saved?.analysis.version === ANALYSIS_VERSION ? saved.analysis : undefined;
  return {
    ...row,
    media,
    ...(analysis ? { analysis } : {}),
    source: projectSource(row),
  };
}

/** Insert or replace a project, then prune to MAX_PROJECTS. Returns the id. */
export async function putProject(input: ProjectWrite): Promise<string> {
  const now = Date.now();
  const id = input.id ?? crypto.randomUUID();
  const db = await openDb();
  const tx = db.transaction([STORE, MEDIA_STORE, ANALYSIS_STORE], "readwrite");
  const store = tx.objectStore(STORE);
  const mediaStore = tx.objectStore(MEDIA_STORE);
  const analysisStore = tx.objectStore(ANALYSIS_STORE);

  // A project's media never changes under its id (a new file starts a new
  // project), so it is written only when this id has none yet — the first
  // save, or the first save of a row from before the media store existed.
  const mediaSaved =
    (await idbReq(mediaStore.getKey(id) as IDBRequest<IDBValidKey | undefined>)) !==
    undefined;
  if (!mediaSaved) mediaStore.put({ id, media: input.media } satisfies StoredMedia);
  // Same for the audio summary (a few MB for an hour of audio): written once,
  // not on every edit.
  if (
    input.analysis &&
    (await idbReq(analysisStore.getKey(id) as IDBRequest<IDBValidKey | undefined>)) ===
      undefined
  ) {
    analysisStore.put({ id, analysis: input.analysis } satisfies StoredAnalysis);
  }

  // Read createdAt back in the same transaction as the write, so overlapping
  // saves can't interleave and lose it (and so a save is a single transaction).
  let createdAt = input.createdAt;
  if (createdAt === undefined && input.id !== undefined) {
    const existing = await idbReq(store.get(id) as IDBRequest<StoredProject | undefined>);
    createdAt = existing?.createdAt;
  }

  const record: StoredProject = {
    id,
    name: input.name,
    mediaKind: input.mediaKind,
    duration: input.duration,
    source: isTranscriptSource(input.source) ? input.source : "base",
    transcriptLanguage: isTranscriptLanguage(input.transcriptLanguage)
      ? input.transcriptLanguage
      : DEFAULT_TRANSCRIPT_LANGUAGE,
    words: input.words,
    showDeleted: input.showDeleted,
    manualCuts: input.manualCuts ?? [],
    sceneBoundaries: input.sceneBoundaries ?? [],
    speakers: input.speakers ?? [],
    removedFillerRecords: input.removedFillerRecords ?? [],
    projectFillerRules: input.projectFillerRules ?? [],
    scriptNotes: input.scriptNotes ?? [],
    untranscribedCandidates: input.untranscribedCandidates ?? [],
    prolongationCandidates: input.prolongationCandidates ?? [],
    dismissedReviewKeys: input.dismissedReviewKeys ?? [],
    ignoredDuplicateGroupIds: input.ignoredDuplicateGroupIds ?? [],
    removedDuplicateWordIds: input.removedDuplicateWordIds ?? [],
    ...(input.speed ? { speed: input.speed } : {}),
    ...(input.regenerations?.length ? { regenerations: input.regenerations } : {}),
    mediaType: input.mediaType,
    ...(input.sourcePath
      ? {
          sourcePath: input.sourcePath,
          sourceSize: input.sourceSize,
          sourceMtime: input.sourceMtime,
        }
      : {}),
    createdAt: createdAt ?? now,
    updatedAt: now,
  };

  store.put(record);

  // Prune oldest beyond the cap (never delete the record we just wrote). The
  // updatedAt index yields primary keys oldest-first, so pruning doesn't have to
  // deserialize every stored media blob the way getAll() would.
  const keys = await idbReq(
    store.index("updatedAt").getAllKeys() as IDBRequest<IDBValidKey[]>
  );
  let excess = keys.length - MAX_PROJECTS;
  for (const key of keys) {
    if (excess <= 0) break;
    if (key === id) continue;
    store.delete(key);
    mediaStore.delete(key);
    analysisStore.delete(key);
    excess--;
  }

  await txDone(tx);
  return id;
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE, MEDIA_STORE, ANALYSIS_STORE], "readwrite");
  tx.objectStore(STORE).delete(id);
  tx.objectStore(MEDIA_STORE).delete(id);
  tx.objectStore(ANALYSIS_STORE).delete(id);
  await txDone(tx);
}

/** Reconstruct a File from a stored project for preview/export. */
export function fileFromProject(project: ProjectRecord): File {
  return new File([project.media], project.name, {
    type: project.mediaType || project.media.type || undefined,
    lastModified: project.updatedAt,
  });
}
