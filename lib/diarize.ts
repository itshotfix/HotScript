/**
 * Windowing and speaker stitching for pyannote segmentation.
 *
 * pyannote-segmentation-3.0 is a *local* model: it was trained on 10 s windows
 * and emits a powerset class per frame, where the mapping from class index to
 * a person is arbitrary and only stable within one forward pass. Running it
 * over a whole recording in one pass — which is what the worker used to do —
 * is therefore not only unnecessary, it is the single largest allocation in
 * the app:
 *
 * - the feature extractor builds one `[1, 1, num_samples]` tensor (230 MB of
 *   float32 for an hour at 16 kHz),
 * - the SincNet frontend convolves that into activations several times larger
 *   again inside the onnxruntime heap,
 * - and `post_process_speaker_diarization` calls `logits.tolist()`, turning
 *   ~213k frames into as many small JS arrays before softmaxing each one.
 *
 * Chromium usually throws somewhere in there and the worker falls back to a
 * single speaker; WebKit kills the tab instead ("This webpage was reloaded
 * because it was using significant memory"). Either way nobody gets speakers
 * on a long file today.
 *
 * So the audio is windowed. Each window costs a bounded, small amount of
 * memory, and the cost of windowing is that class 2 in one window is not class
 * 2 in the next. Consecutive windows therefore overlap, and the overlap is used
 * to match this window's classes onto the ones already emitted — the classic
 * permutation-matching stitch. Everything here is pure and takes plain segment
 * lists, so it is tested without loading a model.
 */

/** One contiguous run of a single pyannote powerset class. */
export interface DiarizationSegment {
  /** Powerset class index. 0 is "no speaker"; higher indices are speakers. */
  id: number;
  start: number;
  end: number;
  confidence: number;
}

/** One window's raw result, with times relative to the window start. */
export interface DiarizationWindow {
  /** Media-time offset of this window's first sample. */
  offsetS: number;
  /** Length of the audio actually fed to the model. */
  durationS: number;
  segments: DiarizationSegment[];
}

export interface WindowSpan {
  startSample: number;
  endSample: number;
}

/**
 * Window length in seconds.
 *
 * Well above the model's 10 s training window (longer context segments more
 * consistently) but short enough that one forward pass stays small: 30 s is
 * 480k samples, ~2 MB of input against 230 MB for an hour.
 */
export const DIARIZE_WINDOW_S = 30;

/**
 * Overlap between consecutive windows, in seconds.
 *
 * This is the only evidence available for matching one window's classes onto
 * the previous window's, so it has to be long enough to contain speech from
 * the speakers who span the boundary. Five seconds covers a normal
 * conversational turn without adding much recomputation (a sixth of each
 * window is decoded twice).
 */
export const DIARIZE_OVERLAP_S = 5;

/**
 * Ignore a candidate match supported by less than this many seconds of shared
 * activity. Below it the "match" is usually a stray frame or two, and inventing
 * a new speaker is the better failure: a wrong merge silently attributes one
 * person's words to another, whereas a spurious extra speaker is visible and
 * fixable from the transcript's speaker labels.
 */
const MIN_MATCH_S = 0.25;

/**
 * Split `totalSamples` into overlapping windows.
 *
 * The final window is snapped back so it ends exactly at the audio end rather
 * than being short — a runt window carries too little context for the model to
 * segment well, and stitching it is exactly where a short window fails.
 */
export function diarizationWindows(
  totalSamples: number,
  sampleRate: number,
  { windowS = DIARIZE_WINDOW_S, overlapS = DIARIZE_OVERLAP_S } = {}
): WindowSpan[] {
  if (totalSamples <= 0) return [];
  const windowSamples = Math.max(1, Math.round(windowS * sampleRate));
  const overlapSamples = Math.max(0, Math.round(overlapS * sampleRate));
  if (totalSamples <= windowSamples) {
    return [{ startSample: 0, endSample: totalSamples }];
  }

  const step = Math.max(1, windowSamples - overlapSamples);
  const spans: WindowSpan[] = [];
  for (let start = 0; start < totalSamples; start += step) {
    const end = Math.min(totalSamples, start + windowSamples);
    // Snap the tail window back so it is full length instead of a runt.
    const snappedStart = end === totalSamples ? Math.max(0, end - windowSamples) : start;
    spans.push({ startSample: snappedStart, endSample: end });
    if (end === totalSamples) break;
  }
  return spans;
}

type Interval = [number, number];

/** Total length of the intersection of two interval lists. */
function overlapDuration(a: Interval[], b: Interval[]): number {
  let total = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) total += hi - lo;
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return total;
}

/** Intervals of `segments` belonging to `id`, clipped to [lo, hi]. */
function intervalsFor(
  segments: DiarizationSegment[],
  id: number,
  lo: number,
  hi: number
): Interval[] {
  const out: Interval[] = [];
  for (const s of segments) {
    if (s.id !== id) continue;
    const start = Math.max(s.start, lo);
    const end = Math.min(s.end, hi);
    if (end > start) out.push([start, end]);
  }
  return out;
}

/**
 * Stitch per-window results into one timeline with globally consistent ids.
 *
 * Each window's classes are matched onto the already-emitted ones by how much
 * activity they share in the region the two windows have in common, greedily,
 * best pair first. A class with no good match becomes a new speaker. Windows
 * contribute segments only from the midpoint of their overlap with the previous
 * window, so every instant is described exactly once, by whichever window has
 * more context around it.
 */
export function stitchDiarizationWindows(windows: DiarizationWindow[]): DiarizationSegment[] {
  const emitted: DiarizationSegment[] = [];
  let nextGlobalId = 1;
  let prevWindowEnd = -Infinity;

  for (let k = 0; k < windows.length; k++) {
    const w = windows[k];
    const winStart = w.offsetS;
    const winEnd = w.offsetS + w.durationS;

    // Absolute-time, speaker-only segments for this window.
    const local = w.segments
      .filter((s) => s.id !== 0 && s.end > s.start)
      .map((s) => ({
        ...s,
        start: s.start + winStart,
        end: Math.min(s.end + winStart, winEnd),
      }))
      .filter((s) => s.end > s.start);

    // Region shared with the previous window: the only place the two agree
    // about what happened, and so the only usable matching evidence.
    const shareLo = winStart;
    const shareHi = Math.min(prevWindowEnd, winEnd);
    const hasShared = k > 0 && shareHi > shareLo;
    // Emit from the middle of the shared region, so each side contributes the
    // half it saw with more surrounding context.
    const emitFrom = hasShared ? (shareLo + shareHi) / 2 : winStart;

    const localIds = [...new Set(local.map((s) => s.id))];
    const mapping = new Map<number, number>();

    if (hasShared) {
      const globalIds = [...new Set(emitted.map((s) => s.id))];
      const localIntervals = new Map(
        localIds.map((id) => [id, intervalsFor(local, id, shareLo, shareHi)])
      );
      const globalIntervals = new Map(
        globalIds.map((id) => [id, intervalsFor(emitted, id, shareLo, shareHi)])
      );

      const candidates: Array<{ local: number; global: number; score: number }> = [];
      for (const localId of localIds) {
        for (const globalId of globalIds) {
          const score = overlapDuration(
            localIntervals.get(localId)!,
            globalIntervals.get(globalId)!
          );
          if (score >= MIN_MATCH_S) candidates.push({ local: localId, global: globalId, score });
        }
      }
      // Greedy best-first. With at most a handful of classes per window this is
      // equivalent to an optimal assignment in every realistic case, without
      // the machinery.
      candidates.sort((a, b) => b.score - a.score);
      const takenGlobal = new Set<number>();
      for (const c of candidates) {
        if (mapping.has(c.local) || takenGlobal.has(c.global)) continue;
        mapping.set(c.local, c.global);
        takenGlobal.add(c.global);
      }
    }

    for (const id of localIds) {
      if (!mapping.has(id)) mapping.set(id, nextGlobalId++);
    }

    for (const s of local) {
      const start = Math.max(s.start, emitFrom);
      if (s.end <= start) continue;
      emitted.push({ ...s, id: mapping.get(s.id)!, start, end: s.end });
    }
    prevWindowEnd = winEnd;
  }

  emitted.sort((a, b) => a.start - b.start || a.end - b.end);
  return mergeAdjacent(emitted);
}

/**
 * Join runs of the same speaker split only by a window boundary. Confidence is
 * averaged by duration so a merged run reports the confidence of the whole span
 * rather than of whichever piece happened to come last.
 */
function mergeAdjacent(segments: DiarizationSegment[]): DiarizationSegment[] {
  const out: DiarizationSegment[] = [];
  for (const s of segments) {
    const prev = out[out.length - 1];
    if (prev && prev.id === s.id && s.start - prev.end <= 1e-6) {
      const prevLen = prev.end - prev.start;
      const thisLen = s.end - s.start;
      const total = prevLen + thisLen;
      prev.confidence =
        total > 0 ? (prev.confidence * prevLen + s.confidence * thisLen) / total : prev.confidence;
      prev.end = Math.max(prev.end, s.end);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

/** Assign a speaker to each word from the diarization segments. */
export function assignSpeakers(
  words: Array<{ start: number; end: number; speaker: number }>,
  segments: DiarizationSegment[]
): void {
  // Segment id 0 is "no speaker" (silence/noise); ignore it.
  const speech = segments.filter((s) => s.id !== 0);
  if (speech.length === 0) {
    for (const w of words) w.speaker = 0;
    return;
  }
  // Both lists run in time order, so a single cursor walks them together.
  // Rescanning every segment per word is O(words x segments) — fine on a clip,
  // but an hour of speech is thousands of each and this used to be unreachable
  // only because diarizing a file that long failed outright.
  const byStart = [...speech].sort((a, b) => a.start - b.start);
  let cursor = 0;

  const idMap = new Map<number, number>(); // pyannote id -> sequential index
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    // Advance past segments that end before this word and can no longer be the
    // containing one. Words are in time order, so this never rewinds.
    while (cursor + 1 < byStart.length && byStart[cursor].end <= mid) cursor++;

    let seg: DiarizationSegment | undefined;
    let best = Infinity;
    // The containing segment, or failing that the nearest, is at the cursor or
    // immediately beside it — a constant-size neighbourhood, not a full scan.
    for (let i = Math.max(0, cursor - 1); i < byStart.length && i <= cursor + 1; i++) {
      const s = byStart[i];
      if (mid >= s.start && mid < s.end) {
        seg = s;
        break;
      }
      const d = mid < s.start ? s.start - mid : mid - s.end;
      if (d < best) {
        best = d;
        seg = s;
      }
    }
    const raw = seg ? seg.id : -1;
    if (raw >= 0 && !idMap.has(raw)) idMap.set(raw, idMap.size);
    w.speaker = raw >= 0 ? (idMap.get(raw) as number) : 0;
  }
}

// ---------------------------------------------------------------------------
// Recording-wide speakers from voice fingerprints.
//
// Stitching by overlap (above) invents a new speaker whenever someone is quiet
// across a window boundary, and it treats overlapped speech (powerset classes
// 4-6) as a person of its own, so two people often came out as three. The
// clustered path instead gives every (window, local speaker) a WeSpeaker
// embedding and clusters them over the whole recording, like pyannote 3.1 and
// scripts/diarize_speakers.py (the desktop engine) do.
// ---------------------------------------------------------------------------

/** pyannote segmentation 3.0 powerset class -> active local speakers. */
export const POWERSET_SPEAKERS: ReadonlyArray<readonly number[]> = [
  [],
  [0],
  [1],
  [2],
  [0, 1],
  [0, 2],
  [1, 2],
];

/** Same as CLUSTER_THRESHOLD in scripts/diarize_speakers.py (pyannote 3.1). */
export const SPEAKER_CLUSTER_THRESHOLD = 0.7045654963945799;
/** Clean speech one local speaker needs for a fingerprint. */
export const MIN_EMBED_S = 1.0;
const MIN_CLUSTER_S = 6.0;
const MIN_CLUSTER_SHARE = 0.03;

/** One window's local speaker, with absolute times. */
export interface LocalSpeakerTurn {
  window: number;
  local: number;
  /** Times only this speaker is talking: the clean audio for a fingerprint. */
  exclusive: Array<[number, number]>;
  exclusiveS: number;
  /** All times this speaker is talking, overlaps included. */
  speechS: number;
}

export function localSpeakerTurns(windows: DiarizationWindow[]): LocalSpeakerTurn[] {
  const out: LocalSpeakerTurn[] = [];
  windows.forEach((w, window) => {
    for (let local = 0; local < 3; local++) {
      const exclusive: Array<[number, number]> = [];
      let exclusiveS = 0;
      let speechS = 0;
      for (const s of w.segments) {
        const speakers = POWERSET_SPEAKERS[s.id] ?? [];
        if (!speakers.includes(local) || s.end <= s.start) continue;
        speechS += s.end - s.start;
        if (speakers.length === 1) {
          exclusive.push([w.offsetS + s.start, w.offsetS + s.end]);
          exclusiveS += s.end - s.start;
        }
      }
      if (speechS > 0) out.push({ window, local, exclusive, exclusiveS, speechS });
    }
  });
  return out;
}

function normalize(v: ArrayLike<number>): Float64Array<ArrayBuffer> {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1e-9;
  const out = new Float64Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Centroid-linkage agglomerative clustering on cosine distance, then clusters
 * with too little speech folded into the nearest big one. Returns labels 1..K
 * in order of first appearance.
 */
export function clusterSpeakerEmbeddings(
  embeddings: ArrayLike<number>[],
  weights: number[],
  threshold = SPEAKER_CLUSTER_THRESHOLD
): number[] {
  const n = embeddings.length;
  if (n === 0) return [];
  const unit = embeddings.map(normalize);
  const dim = unit[0].length;
  const sums = unit.map((u) => Float64Array.from(u));
  const counts = new Array<number>(n).fill(1);
  const alive = new Array<boolean>(n).fill(true);
  const labels = Array.from({ length: n }, (_, i) => i);
  const cent: Float64Array<ArrayBuffer>[] = unit.map((u) => Float64Array.from(u));

  // Pairwise centroid distances, updated in place as clusters merge.
  const dist = new Float64Array(n * n).fill(Infinity);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) dist[i * n + j] = dist[j * n + i] = 1 - dot(cent[i], cent[j]);

  for (;;) {
    let bi = -1;
    let bj = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      for (let j = i + 1; j < n; j++) {
        const d = dist[i * n + j];
        if (d < best) {
          best = d;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0 || best > threshold) break;
    for (let k = 0; k < dim; k++) sums[bi][k] += sums[bj][k];
    counts[bi] += counts[bj];
    alive[bj] = false;
    for (let k = 0; k < n; k++) if (labels[k] === bj) labels[k] = bi;
    cent[bi] = normalize(sums[bi].map((x) => x / counts[bi]));
    for (let k = 0; k < n; k++) {
      dist[bj * n + k] = dist[k * n + bj] = Infinity;
      if (k === bi || !alive[k]) continue;
      dist[bi * n + k] = dist[k * n + bi] = 1 - dot(cent[bi], cent[k]);
    }
  }

  const centroidOf = (label: number) => {
    const acc = new Float64Array(dim);
    labels.forEach((l, k) => {
      if (l === label) for (let d = 0; d < dim; d++) acc[d] += unit[k][d];
    });
    return normalize(acc);
  };
  const total = weights.reduce((a, b) => a + b, 0);
  const minSpeech = Math.max(MIN_CLUSTER_S, MIN_CLUSTER_SHARE * total);
  for (;;) {
    const speech = new Map<number, number>();
    labels.forEach((l, k) => speech.set(l, (speech.get(l) ?? 0) + weights[k]));
    if (speech.size <= 1) break;
    const small = [...speech.keys()].filter((l) => speech.get(l)! < minSpeech);
    const big = [...speech.keys()].filter((l) => speech.get(l)! >= minSpeech);
    if (small.length === 0 || big.length === 0) break;
    const k = small.reduce((a, b) => (speech.get(a)! <= speech.get(b)! ? a : b));
    const ck = centroidOf(k);
    const target = big.reduce((a, b) => (dot(ck, centroidOf(a)) >= dot(ck, centroidOf(b)) ? a : b));
    for (let i = 0; i < n; i++) if (labels[i] === k) labels[i] = target;
  }

  const order = new Map<number, number>();
  return labels.map((l) => {
    if (!order.has(l)) order.set(l, order.size + 1);
    return order.get(l)!;
  });
}

/**
 * One timeline with recording-wide ids. Each instant comes from the window
 * whose centre is nearest; overlapped speech goes to whichever of the
 * overlapping people talks most in that window; local speakers without a
 * fingerprint are left out (their words take the nearest labelled speaker).
 */
export function clusteredDiarizationSegments(
  windows: DiarizationWindow[],
  turns: LocalSpeakerTurn[],
  globalIds: Map<string, number>
): DiarizationSegment[] {
  const key = (w: number, l: number) => `${w}:${l}`;
  const speechOf = new Map(turns.map((t) => [key(t.window, t.local), t.speechS]));
  const centres = windows.map((w) => w.offsetS + w.durationS / 2);
  const out: DiarizationSegment[] = [];
  windows.forEach((w, wi) => {
    const lo = wi === 0 ? -Infinity : (centres[wi - 1] + centres[wi]) / 2;
    const hi = wi === windows.length - 1 ? Infinity : (centres[wi] + centres[wi + 1]) / 2;
    for (const s of w.segments) {
      const active = (POWERSET_SPEAKERS[s.id] ?? []).filter((l) => globalIds.has(key(wi, l)));
      if (active.length === 0) continue;
      const local = active.reduce((a, b) =>
        (speechOf.get(key(wi, a)) ?? 0) >= (speechOf.get(key(wi, b)) ?? 0) ? a : b
      );
      const start = Math.max(w.offsetS + s.start, lo);
      const end = Math.min(w.offsetS + s.end, hi);
      if (end <= start) continue;
      out.push({ id: globalIds.get(key(wi, local))!, start, end, confidence: s.confidence });
    }
  });
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return mergeAdjacent(out);
}
