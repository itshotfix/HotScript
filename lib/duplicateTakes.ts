/**
 * HotScript Duplicate Take Intelligence Engine (Multilingual, Hinglish default).
 *
 * Implements two distinct detection types:
 * - TYPE 1: Exact / near-identical repeated takes of the same intended line.
 * - TYPE 2: Partial / incomplete / restarted takes leading into or echoing
 *   a more complete performance.
 *
 * Strictly performs group-level analysis, ranks completeness vs redundancy,
 * protects unique content, never destroys original transcript text/timestamps,
 * and never auto-deletes media until the user confirms.
 */

import type { TranscriptLanguage } from "./languages";
import {
  canonicalizePhoneticToken,
  getDuplicateLanguageProfile,
  isIndicPhoneticPiece,
  isMeaningfulToken,
  normalizeWordForComparison,
  tokensRoughlyEqual,
  type CanonicalWordPiece,
  type DuplicateLanguageProfile,
} from "./scriptEquivalence";
import type { Word } from "./types";

/**
 * Word lists for the language being analysed. Set for the duration of one
 * synchronous `analyzeDuplicateTakes` / `planDuplicateRemoval` call (see
 * `withLanguageProfile`); defaults to Hinglish.
 */
let activeProfile: DuplicateLanguageProfile = getDuplicateLanguageProfile("hinglish");

function withLanguageProfile<T>(language: TranscriptLanguage | undefined, fn: () => T): T {
  const previous = activeProfile;
  activeProfile = getDuplicateLanguageProfile(language ?? "hinglish");
  try {
    return fn();
  } finally {
    activeProfile = previous;
  }
}

const isStopword = (tok: string): boolean => activeProfile.stopwords.has(tok);
const isIncompleteTrailing = (tok: string): boolean => activeProfile.incompleteTrailing.has(tok);
const isContentToken = (tok: string): boolean => isMeaningfulToken(tok, activeProfile.stopwords);
/** Commas in Latin, Urdu/Arabic and CJK text. */
const TRAILING_COMMA_RE = /[,،、，]\s*$/u;

export type DuplicateMatchType = "type1" | "type2";

export type TakeRecommendedAction = "keep" | "remove" | "needs-review";

export type GroupReviewStatus = "recommended" | "manual-review" | "ignored" | "resolved";

export interface TakeScores {
  similarity: number;
  completeness: number;
  redundancy: number;
  confidence: number;
}

export interface DuplicateTake {
  id: string;
  groupId: string;
  indexInGroup: number;
  wordIds: number[];
  start: number;
  end: number;
  speaker: number;
  text: string;
  canonicalTokens: string[];
  scores: TakeScores;
  isComplete: boolean;
  abruptEnding: boolean;
  completenessStatus: "complete" | "incomplete" | "partial";
  recommendedAction: TakeRecommendedAction;
  /** Meaning-bearing canonical tokens present in this take that are absent from other/keeper takes. */
  uniqueTokens: string[];
  uniqueWordIds: number[];
  uniqueContentWarning: string | null;
  explanation: string;
}

export interface DuplicateTakeGroup {
  id: string;
  groupNumber: number;
  matchType: DuplicateMatchType;
  takes: DuplicateTake[];
  overallConfidence: number;
  status: GroupReviewStatus;
  recommendedKeeperId: string | null;
  suggestedRemovalIds: string[];
  crossSpeaker: boolean;
  hasUniqueContentWarning: boolean;
  summary: string;
  explanation: string;
}

export interface DuplicateTakeAnalysis {
  groups: DuplicateTakeGroup[];
  takeCount: number;
  suggestedRemovalCount: number;
  language: TranscriptLanguage;
  elapsedMs: number;
  /** Set to the end timestamp (seconds) of the last checked segment when > MAX_CANDIDATES_FOR_COMPARISON. */
  truncatedAtSeconds?: number;
}

interface CandidateSegment {
  segId: string;
  words: Word[];
  pieces: CanonicalWordPiece[];
  canonicalTokens: string[];
  /** Maps each canonical token index back to its source `Word.id`. */
  tokenToWordId: number[];
  /** Parallel to `canonicalTokens`: true if the token came from Devanagari/Mixed text. */
  tokenIsDevanagari: boolean[];
  contentTokens: string[];
  contentIsDevanagari: boolean[];
  start: number;
  end: number;
  speaker: number;
  text: string;
  hasSentenceEndPunct: boolean;
  hasIncompleteDash: boolean;
  hasEllipsis: boolean;
  trailingPauseS: number;
  abruptEnding: boolean;
  /** The word spoken just before this segment (text and canonical key), if any. */
  prevText?: string;
  prevKey?: string;
}

interface PairEvidence {
  a: number;
  b: number;
  matchType: DuplicateMatchType;
  score: number;
  symmetricSim: number;
  containmentShortInLong: number;
  prefixRatio: number;
  sharedContentCount: number;
  crossSpeaker: boolean;
}

const PAUSE_SPLIT_S = 0.95;
/**
 * Takes further apart than this are never removed automatically. Retakes are
 * said within moments of each other; a line repeated minutes later is usually
 * a deliberate callback (same idea as Retake's RETAKE_MAX_SPAN_S = 90 s).
 */
const MAX_AUTO_REMOVE_GAP_S = 90;

function formatGap(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  return `${Math.round(seconds / 60)} min`;
}
const RESTART_MIN_PAUSE_S = 0.2;
const MAX_CANDIDATES_FOR_COMPARISON = 1200;

function consonantSkeleton(tok: string): string {
  const dropped = tok
    .toLowerCase()
    // Latin "c" (not "ch") sounds like /k/ in the loanwords that get written
    // in Devanagari: "crazy" ~ "क्रेजी" (kreji), "click" ~ "क्लिक".
    .replace(/c(?!h)/g, "k")
    .replace(/[aeiouy]/g, "");
  return dropped.replace(/(.)\1+/g, "$1");
}

function tokensMatchWithCrossScript(
  a: string,
  aIsDeva: boolean,
  b: string,
  bIsDeva: boolean
): boolean {
  if (tokensRoughlyEqual(a, b)) return true;
  if (aIsDeva !== bIsDeva) {
    const skA = consonantSkeleton(a);
    const skB = consonantSkeleton(b);
    if (skA.length >= 1 && skA === skB) return true;
    // English loanwords as ASR spells them in Devanagari: "month" ~ "मन्त"
    // (th -> t), "software" ~ "सॉफ्टर" (one consonant dropped inside).
    const lA = loanwordSkeleton(a, aIsDeva);
    const lB = loanwordSkeleton(b, bIsDeva);
    if (lA.length >= 2 && lA === lB) return true;
    if (Math.min(lA.length, lB.length) >= 3 && oneInteriorDeletion(lA, lB)) return true;
    // A plural "s" one script adds and the other drops: "video" ~ "वीडियोस",
    // "take" ~ "टेक्स".
    if (Math.min(lA.length, lB.length) >= 2 && (lA + "j" === lB || lB + "j" === lA)) return true;
  }
  return false;
}

function loanwordSkeleton(tok: string, isDeva: boolean): string {
  // English spelling -> how it is said (and so how ASR writes it in
  // Devanagari): "option" ~ "ऑप्शन", "language" ~ "लैंग्वेज".
  const said = isDeva
    ? tok
    : tok
        .toLowerCase()
        .replace(/[ts]ion$/, "shan")
        .replace(/ua/g, "va")
        .replace(/ge$/, "j");
  // A final s/z is voiced in English loanwords: "release" ~ "रिलीज".
  return consonantSkeleton(said)
    .replace(/th/g, "t")
    .replace(/ph/g, "f")
    .replace(/sh/g, "s")
    .replace(/(.)\1+/g, "$1")
    .replace(/^(.{2,})[sz]$/, "$1j");
}

/** `a` and `b` differ by exactly one dropped consonant that isn't the first or last. */
function oneInteriorDeletion(a: string, b: string): boolean {
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (l.length - s.length !== 1 || s[0] !== l[0] || s[s.length - 1] !== l[l.length - 1])
    return false;
  for (let i = 1; i < l.length - 1; i++) {
    if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  }
  return false;
}

function buildSegmentFromRange(
  words: Word[],
  pieces: CanonicalWordPiece[],
  trailingPauseS: number,
  seqIndex: number
): CandidateSegment | null {
  if (words.length === 0) return null;
  const canonicalTokens: string[] = [];
  const tokenToWordId: number[] = [];
  const tokenIsDevanagari: boolean[] = [];
  const contentTokens: string[] = [];
  const contentIsDevanagari: boolean[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const isDeva = isIndicPhoneticPiece(pieces[i]);
    for (const ct of pieces[i].canonicalTokens) {
      canonicalTokens.push(ct);
      tokenToWordId.push(words[i].id);
      tokenIsDevanagari.push(isDeva);
      if (isContentToken(ct)) {
        contentTokens.push(ct);
        contentIsDevanagari.push(isDeva);
      }
    }
  }
  if (canonicalTokens.length === 0) return null;

  const lastPiece = pieces[pieces.length - 1];
  const lastToken = canonicalTokens[canonicalTokens.length - 1] ?? "";
  const isDevaSentenceEnd = isIndicPhoneticPiece(lastPiece) && lastPiece.hasSentenceEndPunct;
  const abruptEnding =
    lastPiece.hasIncompleteDash ||
    lastPiece.hasEllipsis ||
    (isIncompleteTrailing(lastToken) && !isDevaSentenceEnd) ||
    (!lastPiece.hasSentenceEndPunct && canonicalTokens.length <= 4 && trailingPauseS >= 0.4);

  return {
    segId: `seg-${seqIndex}-${words[0].id}-${words[words.length - 1].id}`,
    words,
    pieces,
    canonicalTokens,
    tokenToWordId,
    tokenIsDevanagari,
    contentTokens,
    contentIsDevanagari,
    start: words[0].start,
    end: words[words.length - 1].end,
    speaker: words[0].speaker,
    text: words.map((w) => w.text).join(" "),
    hasSentenceEndPunct: lastPiece.hasSentenceEndPunct,
    hasIncompleteDash: lastPiece.hasIncompleteDash,
    hasEllipsis: lastPiece.hasEllipsis,
    trailingPauseS,
    abruptEnding,
  };
}

/**
 * Scan within an unpunctuated / continuous run of words for inline self-restarts
 * (e.g., "I wanted to tell you I wanted to tell you something important" or
 * "... how to talk | इसमें से एक skill ... | इसमें से एक skill ...").
 */
function findInlineRestartSplits(sliceWords: Word[], slicePieces: CanonicalWordPiece[]): number[] {
  const splitSet = new Set<number>();
  const n = sliceWords.length;
  if (n < 5) return [];

  const getBigram = (idx: number): [string, string] | null => {
    if (idx < 0 || idx + 1 >= n) return null;
    const t0 = slicePieces[idx].canonicalTokens[0];
    const t1 = slicePieces[idx].canonicalTokens[1] ?? slicePieces[idx + 1]?.canonicalTokens[0];
    if (!t0 || !t1) return null;
    return [t0, t1];
  };

  // Pass 1: anchor-start prefix repeat (immediate restart of current clause opening)
  let anchorStart = 0;
  for (let i = 2; i + 1 < n; i++) {
    const gap = sliceWords[i].start - sliceWords[i - 1].end;
    const prevDashOrEllipsis =
      slicePieces[i - 1].hasIncompleteDash || slicePieces[i - 1].hasEllipsis;
    const anchorBg = getBigram(anchorStart);
    const candBg = getBigram(i);
    if (!anchorBg || !candBg) continue;

    const bigramMatches =
      tokensRoughlyEqual(anchorBg[0], candBg[0]) && tokensRoughlyEqual(anchorBg[1], candBg[1]);
    const hasContentAnchor = !isStopword(anchorBg[0]) || !isStopword(anchorBg[1]);

    if (
      bigramMatches &&
      (hasContentAnchor || gap >= RESTART_MIN_PAUSE_S || prevDashOrEllipsis) &&
      i - anchorStart >= 2
    ) {
      splitSet.add(i);
      anchorStart = i;
      i += 1;
    }
  }

  // Pass 2: mid-clause 3-token (or pause-delimited 2-token) restart inside long unpunctuated blocks
  for (let j = 0; j + 3 < n; j++) {
    const bgJ = getBigram(j);
    if (!bgJ) continue;
    const t2J = slicePieces[j + 2]?.canonicalTokens[0];
    const gapBeforeJ = j === 0 ? 0 : sliceWords[j].start - sliceWords[j - 1].end;

    const limitI = Math.min(n - 2, j + 28);
    for (let i = j + 2; i <= limitI; i++) {
      const bgI = getBigram(i);
      if (!bgI) continue;
      if (!tokensRoughlyEqual(bgJ[0], bgI[0]) || !tokensRoughlyEqual(bgJ[1], bgI[1])) {
        continue;
      }
      const t2I = slicePieces[i + 2]?.canonicalTokens[0];
      const trigramMatch = Boolean(t2J && t2I && tokensRoughlyEqual(t2J, t2I));
      const gapBeforeI = sliceWords[i].start - sliceWords[i - 1].end;
      const contentInMatch =
        (!isStopword(bgJ[0]) ? 1 : 0) +
        (!isStopword(bgJ[1]) ? 1 : 0) +
        (trigramMatch && t2J && !isStopword(t2J) ? 1 : 0);

      // Require either a 3-word match or a 2-word content match with a micro-pause (>=0.3s)
      if (
        (trigramMatch && contentInMatch >= 1) ||
        (contentInMatch >= 1 && (gapBeforeI >= 0.3 || gapBeforeJ >= 0.35))
      ) {
        let snapJ = j;
        for (let back = 1; back <= 2 && j - back > 0; back++) {
          const prevGap = sliceWords[j - back].start - sliceWords[j - back - 1].end;
          const prevTok = slicePieces[j - back].canonicalTokens[0] ?? "";
          if (prevGap >= 0.35 && isStopword(prevTok)) {
            snapJ = j - back;
            break;
          }
          if (!isStopword(prevTok)) break;
        }
        const gapBeforeSnap = snapJ === 0 ? 0 : sliceWords[snapJ].start - sliceWords[snapJ - 1].end;
        if (snapJ > 0 && (gapBeforeSnap >= 0.35 || i - snapJ >= 3)) {
          splitSet.add(snapJ);
        }
        splitSet.add(i);
        j = i - 1;
        break;
      }
    }
  }

  return Array.from(splitSet).sort((a, b) => a - b);
}

/**
 * Step A — Prepare transcript candidate segments using punctuation, pauses,
 * speaker switches, and inline restart evidence.
 */
function segmentTranscriptForDuplicatesWithMeta(
  words: Word[],
  extraSplitWordIds: ReadonlySet<number> = new Set()
): { segments: CandidateSegment[]; truncatedAtSeconds?: number } {
  const activeWords = words.filter((w) => !w.deleted);
  if (activeWords.length === 0) return { segments: [] };

  const pieces = activeWords.map((w, idx) => normalizeWordForComparison(w.text, idx, w.id));

  // First split on strong boundaries (sentence punctuation, >=0.65s pauses, speaker change, ellipsis/dash pause)
  const rawClauses: Array<{ start: number; end: number; pauseAfter: number }> = [];
  let clauseStart = 0;
  for (let i = 0; i < activeWords.length; i++) {
    const isLast = i === activeWords.length - 1;
    const gapAfter = isLast ? 0 : activeWords[i + 1].start - activeWords[i].end;
    const speakerChanged = !isLast && activeWords[i + 1].speaker !== activeWords[i].speaker;
    const punctBreak =
      pieces[i].hasSentenceEndPunct || pieces[i].hasIncompleteDash || pieces[i].hasEllipsis;

    if (isLast || punctBreak || gapAfter >= PAUSE_SPLIT_S || speakerChanged) {
      rawClauses.push({ start: clauseStart, end: i + 1, pauseAfter: Math.max(0, gapAfter) });
      clauseStart = i + 1;
    }
  }

  // Second pass: subdivide any long clause containing inline restarts
  const segments: CandidateSegment[] = [];
  for (const clause of rawClauses) {
    const cw = activeWords.slice(clause.start, clause.end);
    const cp = pieces.slice(clause.start, clause.end);
    const splitSet = new Set(findInlineRestartSplits(cw, cp));
    for (let k = 1; k < cw.length; k++) {
      if (extraSplitWordIds.has(cw[k].id)) splitSet.add(k);
    }
    const innerSplits = Array.from(splitSet).sort((a, b) => a - b);
    if (innerSplits.length === 0) {
      const seg = buildSegmentFromRange(cw, cp, clause.pauseAfter, segments.length);
      if (seg && seg.canonicalTokens.length >= 2) segments.push(seg);
      continue;
    }

    const cuts = [0, ...innerSplits, cw.length];
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k];
      const b = cuts[k + 1];
      const subPause =
        k === cuts.length - 2 ? clause.pauseAfter : Math.max(0.25, cw[b].start - cw[b - 1].end);
      const seg = buildSegmentFromRange(cw.slice(a, b), cp.slice(a, b), subPause, segments.length);
      if (seg && seg.canonicalTokens.length >= 2) segments.push(seg);
    }
  }

  const indexById = new Map(activeWords.map((w, i) => [w.id, i]));
  for (const seg of segments) {
    const prev = activeWords[(indexById.get(seg.words[0].id) ?? 0) - 1];
    if (prev && prev.speaker === seg.speaker) {
      seg.prevText = prev.text;
      seg.prevKey = canonicalizePhoneticToken(prev.text);
    }
  }

  const truncatedAtSeconds =
    segments.length > MAX_CANDIDATES_FOR_COMPARISON
      ? segments[MAX_CANDIDATES_FOR_COMPARISON - 1].end
      : undefined;

  return {
    segments: segments.slice(0, MAX_CANDIDATES_FOR_COMPARISON),
    truncatedAtSeconds,
  };
}

export function segmentTranscriptForDuplicates(words: Word[]): CandidateSegment[] {
  return segmentTranscriptForDuplicatesWithMeta(words).segments;
}

/**
 * Longest common subsequence length on two canonical token lists, permitting
 * minor ASR fuzzy equivalence and cross-script consonant skeleton matching.
 */
function orderedLcsLength(
  a: string[],
  b: string[],
  aIsDeva?: boolean[],
  bIsDeva?: boolean[]
): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  const dp = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    let prev = 0;
    const dA = aIsDeva ? aIsDeva[i - 1] : false;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const dB = bIsDeva ? bIsDeva[j - 1] : false;
      const eq =
        aIsDeva && bIsDeva
          ? tokensMatchWithCrossScript(a[i - 1], dA, b[j - 1], dB)
          : tokensRoughlyEqual(a[i - 1], b[j - 1]);
      if (eq) {
        dp[j] = prev + 1;
      } else if (dp[j - 1] > dp[j]) {
        dp[j] = dp[j - 1];
      }
      prev = temp;
    }
  }
  return dp[n];
}

function sharedOpeningLength(
  a: string[],
  b: string[],
  aIsDeva?: boolean[],
  bIsDeva?: boolean[]
): number {
  const limit = Math.min(a.length, b.length);
  let k = 0;
  while (k < limit) {
    const eq =
      aIsDeva && bIsDeva
        ? tokensMatchWithCrossScript(a[k], aIsDeva[k], b[k], bIsDeva[k])
        : tokensRoughlyEqual(a[k], b[k]);
    if (!eq) break;
    k++;
  }
  return k;
}

/**
 * Two clauses built on the same frame and joined by "and"/"और"/a comma, with
 * one slot changed: "मैं आपको ये दिखाऊंगा और | मैं आपको वो दिखाऊंगा।",
 * "Quiero esto y | quiero aquello." That is a parallel sentence (or a list),
 * not a retake, even when the changed word is a function word.
 */
function isParallelClausePair(segA: CandidateSegment, segB: CandidateSegment): boolean {
  const [earlier, later] = segA.start <= segB.start ? [segA, segB] : [segB, segA];
  if (later.start - earlier.end > 2.5 || earlier.speaker !== later.speaker) return false;
  const lastWord = earlier.words[earlier.words.length - 1];
  const lastTok = earlier.canonicalTokens[earlier.canonicalTokens.length - 1] ?? "";
  const endsWithJoiner = isClauseJoiner(lastTok);
  if (!endsWithJoiner && !TRAILING_COMMA_RE.test(lastWord.text)) return false;
  const bodyLen = earlier.canonicalTokens.length - (endsWithJoiner ? 1 : 0);
  const body = earlier.canonicalTokens.slice(0, bodyLen);
  const bodyDeva = earlier.tokenIsDevanagari.slice(0, bodyLen);
  if (bodyLen < 2 || Math.abs(bodyLen - later.canonicalTokens.length) > 1) return false;
  const lcs = orderedLcsLength(body, later.canonicalTokens, bodyDeva, later.tokenIsDevanagari);
  // Same frame (all but one or two words shared) with at least one substitution.
  return lcs < bodyLen && lcs >= Math.max(1, bodyLen - 2) && lcs >= Math.ceil(bodyLen * 0.5);
}

/**
 * "X की नहीं | X" / "X or not | X": a clause ending in a negation followed
 * straight away by the same clause is an either-or question, not a retake.
 */
function isEitherOrPair(segA: CandidateSegment, segB: CandidateSegment): boolean {
  const [earlier, later] = segA.start <= segB.start ? [segA, segB] : [segB, segA];
  if (later.start - earlier.end > 2.5 || earlier.speaker !== later.speaker) return false;
  const toks = earlier.canonicalTokens;
  if (toks.length < 2 || !isNegation(toks[toks.length - 1])) return false;
  const prefix = sharedOpeningLength(
    toks,
    later.canonicalTokens,
    earlier.tokenIsDevanagari,
    later.tokenIsDevanagari
  );
  return prefix >= 1 && prefix >= toks.length - 2;
}

/**
 * "…ପଞ୍ଚମ | ସ୍ଥାନ ହାସଲ କରିଥିଲେ … ନବମ | ସ୍ଥାନ ହାସଲ କରିଥିଲେ" ("came fifth … came
 * ninth"), "won 3 | gold medals … won 5 | gold medals": the same phrase right
 * after two different numbers is two facts, not a retake.
 */
function followsDifferentNumbers(segA: CandidateSegment, segB: CandidateSegment): boolean {
  if (
    !segA.prevText ||
    !segB.prevText ||
    segA.prevKey === undefined ||
    segB.prevKey === undefined
  ) {
    return false;
  }
  if (segA.prevKey === segB.prevKey) return false;
  return isNumberToken(segA.prevText, segA.prevKey) && isNumberToken(segB.prevText, segB.prevKey);
}

/**
 * Length of the shortest run of `longer` that contains at least all but one
 * of `shorter`'s tokens in order (Infinity when there is none).
 */
function tightestSubsequenceWindow(shorter: CandidateSegment, longer: CandidateSegment): number {
  const a = shorter.canonicalTokens;
  const b = longer.canonicalTokens;
  const need = Math.max(1, a.length - (a.length >= 4 ? 1 : 0));
  const eq = (x: number, y: number) =>
    tokensMatchWithCrossScript(
      a[x],
      shorter.tokenIsDevanagari[x],
      b[y],
      longer.tokenIsDevanagari[y]
    );
  let best = Infinity;
  for (let skipFirst = 0; skipFirst <= a.length - need; skipFirst++) {
    for (let start = 0; start < b.length; start++) {
      if (!eq(skipFirst, start)) continue;
      let matched = 1;
      let y = start + 1;
      for (let x = skipFirst + 1; x < a.length && matched < need; x++) {
        while (y < b.length && !eq(x, y)) y++;
        if (y >= b.length) break;
        matched++;
        y++;
      }
      if (matched >= need) best = Math.min(best, y - start);
    }
  }
  return best;
}

/**
 * `later` repeats `earlier` word for word except its final word (or adds one
 * word there), right after it, same speaker: a corrected retake.
 */
function isCorrectedRepeat(earlier: CandidateSegment, later: CandidateSegment): boolean {
  if (earlier.speaker !== later.speaker || later.start - earlier.end > 2) return false;
  const a = earlier.canonicalTokens;
  const b = later.canonicalTokens;
  if (a.length < 5 || b.length < a.length || b.length > a.length + 1) return false;
  const prefix = sharedOpeningLength(a, b, earlier.tokenIsDevanagari, later.tokenIsDevanagari);
  return prefix === a.length - 1;
}

function scoreCandidatePair(
  segA: CandidateSegment,
  segB: CandidateSegment,
  idxA: number,
  idxB: number
): PairEvidence | null {
  const lenA = segA.canonicalTokens.length;
  const lenB = segB.canonicalTokens.length;
  const minLen = Math.min(lenA, lenB);
  const maxLen = Math.max(lenA, lenB);
  if (minLen < 2) return null;

  const hasDevaA = segA.tokenIsDevanagari.some(Boolean);
  const hasDevaB = segB.tokenIsDevanagari.some(Boolean);
  const hasLatinA = segA.tokenIsDevanagari.some((d) => !d);
  const hasLatinB = segB.tokenIsDevanagari.some((d) => !d);
  const isCrossScript = (hasDevaA && hasLatinB) || (hasDevaB && hasLatinA);

  let sharedContent = 0;
  if (isCrossScript) {
    let sharedA = 0;
    for (let i = 0; i < segA.contentTokens.length; i++) {
      const ct = segA.contentTokens[i];
      const ctDeva = segA.contentIsDevanagari[i];
      if (
        segB.canonicalTokens.some((bt, bIdx) =>
          tokensMatchWithCrossScript(ct, ctDeva, bt, segB.tokenIsDevanagari[bIdx])
        )
      ) {
        sharedA++;
      }
    }
    let sharedB = 0;
    for (let i = 0; i < segB.contentTokens.length; i++) {
      const ct = segB.contentTokens[i];
      const ctDeva = segB.contentIsDevanagari[i];
      if (
        segA.canonicalTokens.some((at, aIdx) =>
          tokensMatchWithCrossScript(ct, ctDeva, at, segA.tokenIsDevanagari[aIdx])
        )
      ) {
        sharedB++;
      }
    }
    sharedContent = segA.contentTokens.length <= segB.contentTokens.length ? sharedA : sharedB;
  } else {
    const contentBSet = new Set(segB.contentTokens);
    for (const ct of segA.contentTokens) {
      if (contentBSet.has(ct) || segB.contentTokens.some((bTok) => tokensRoughlyEqual(ct, bTok))) {
        sharedContent++;
      }
    }
  }

  // Require >=2 shared meaningful content words unless the entire shorter phrase is >=3 tokens identical
  const lcs = orderedLcsLength(
    segA.canonicalTokens,
    segB.canonicalTokens,
    segA.tokenIsDevanagari,
    segB.tokenIsDevanagari
  );
  if (sharedContent < 2 && lcs < 3) return null;

  const minContent = Math.max(1, Math.min(segA.contentTokens.length, segB.contentTokens.length));
  const contentOverlapMin = Math.min(1, sharedContent / minContent);
  const contentJaccard =
    sharedContent /
    Math.max(1, segA.contentTokens.length + segB.contentTokens.length - sharedContent);

  const symmetricSim = (2 * lcs) / (lenA + lenB);
  const containmentShortInLong = lcs / minLen;
  const prefixLen = sharedOpeningLength(
    segA.canonicalTokens,
    segB.canonicalTokens,
    segA.tokenIsDevanagari,
    segB.tokenIsDevanagari
  );
  const prefixRatio = prefixLen / minLen;
  const lengthRatio = minLen / maxLen;
  const crossSpeaker = segA.speaker !== segB.speaker;

  const shorterSeg = lenA <= lenB ? segA : segB;

  // Reject unrelated lines that happen to share generic high-frequency words
  if (contentOverlapMin < 0.5 && lcs < 3) return null;
  if (
    sharedContent < 2 &&
    symmetricSim < 0.78 &&
    !(prefixLen >= 3 && sharedContent >= 1 && (shorterSeg.abruptEnding || prefixRatio >= 0.85))
  ) {
    return null;
  }

  if (isParallelClausePair(segA, segB)) return null;
  if (isEitherOrPair(segA, segB)) return null;
  if (followsDifferentNumbers(segA, segB)) return null;

  // Classify TYPE 1 (exact / near-identical) vs TYPE 2 (partial / incomplete / restarted)
  let matchType: DuplicateMatchType | null = null;
  if (symmetricSim >= 0.75 && lengthRatio >= 0.7 && (sharedContent >= 2 || symmetricSim >= 0.85)) {
    matchType = "type1";
  } else if (
    (containmentShortInLong >= 0.75 || prefixRatio >= 0.65) &&
    (prefixLen >= 2 || lcs >= 3) &&
    contentOverlapMin >= 0.5
  ) {
    // Same-length sentences sharing only an opening phrase ("I wanted to tell you about X"
    // vs "I wanted to tell you about Y") are Type 2 ONLY if one is significantly shorter
    // or one clearly terminates abruptly; two completely different full endings stay separate!
    const shorter = lenA <= lenB ? segA : segB;
    // A partial take is said as one run inside the fuller take. Words that
    // only turn up scattered across a longer sentence ("लड़का लड़की नहीं"
    // vs "मैंने कोई लड़के को लड़की को छेड़ते हुए नहीं देखा") are not a retake.
    const longer = lenA <= lenB ? segB : segA;
    const scattered =
      prefixLen < 2 &&
      tightestSubsequenceWindow(shorter, longer) > shorter.canonicalTokens.length + 2;
    const isGenuinePartialOrRestart =
      !scattered &&
      (lengthRatio < 0.85 || shorter.abruptEnding || prefixRatio >= 0.75 || contentJaccard >= 0.55);
    if (isGenuinePartialOrRestart) {
      matchType = "type2";
    }
  }

  if (!matchType) return null;

  // Cross-speaker identical catchphrases far apart shouldn't aggressively merge unless high similarity
  if (crossSpeaker && matchType === "type2" && containmentShortInLong < 0.85) {
    return null;
  }

  const gapBetween = Math.max(0, segB.start - segA.end);
  const proximityBoost = gapBetween <= 8 ? 0.05 : gapBetween <= 30 ? 0.02 : 0;
  const rawScore =
    matchType === "type1"
      ? symmetricSim * 0.7 + contentJaccard * 0.25 + proximityBoost
      : containmentShortInLong * 0.55 +
        prefixRatio * 0.25 +
        contentOverlapMin * 0.2 +
        proximityBoost;

  const score = Math.min(1, Number(rawScore.toFixed(4)));
  if (score < 0.58) return null;

  return {
    a: idxA,
    b: idxB,
    matchType,
    score,
    symmetricSim,
    containmentShortInLong,
    prefixRatio,
    sharedContentCount: sharedContent,
    crossSpeaker,
  };
}

/**
 * Step B — Indexed candidate pair generation avoiding O(N^2) blowups on long recordings.
 */
function findPairwiseEvidence(segments: CandidateSegment[]): PairEvidence[] {
  const inverted = new Map<string, number[]>();
  const addKey = (key: string, idx: number) => {
    let bucket = inverted.get(key);
    if (!bucket) {
      bucket = [];
      inverted.set(key, bucket);
    }
    if (bucket[bucket.length - 1] !== idx) bucket.push(idx);
  };

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    // Opening bigram + content tokens + content bigrams
    if (s.canonicalTokens.length >= 2) {
      addKey(`open:${s.canonicalTokens[0]}|${s.canonicalTokens[1]}`, i);
    }
    for (const ct of s.contentTokens) {
      addKey(`ct:${ct}`, i);
      const sk = consonantSkeleton(ct);
      if (sk.length >= 2) addKey(`sk:${sk}`, i);
    }
    for (let k = 0; k < s.canonicalTokens.length - 1; k++) {
      const a = s.canonicalTokens[k];
      const b = s.canonicalTokens[k + 1];
      if (!isStopword(a) || !isStopword(b)) {
        addKey(`bg:${a}|${b}`, i);
      }
    }
  }

  const candidatePairs = new Set<string>();
  for (const bucket of inverted.values()) {
    if (bucket.length < 2 || bucket.length > 80) {
      // Skip pathological ultra-common buckets (>80 segments) except prefix bigrams
      continue;
    }
    for (let x = 0; x < bucket.length; x++) {
      for (let y = x + 1; y < bucket.length; y++) {
        const i = bucket[x];
        const j = bucket[y];
        candidatePairs.add(i < j ? `${i}:${j}` : `${j}:${i}`);
      }
    }
  }

  // Fallback for small transcripts (<60 segments) so fuzzy matches (e.g. minor ASR typos)
  // that miss exact token inverted keys are still compared cleanly.
  if (segments.length <= 60) {
    for (let i = 0; i < segments.length; i++) {
      for (let j = i + 1; j < segments.length; j++) {
        candidatePairs.add(`${i}:${j}`);
      }
    }
  }

  const evidence: PairEvidence[] = [];
  for (const pairKey of candidatePairs) {
    const [si, sj] = pairKey.split(":");
    const i = Number(si);
    const j = Number(sj);
    const ev = scoreCandidatePair(segments[i], segments[j], i, j);
    if (ev) evidence.push(ev);
  }
  return evidence;
}

/**
 * Step C — Controlled Group Construction (medoid/all-link guarded clustering
 * that prevents transitive over-grouping across weak pairwise edges).
 */
function buildControlledGroups(
  segments: CandidateSegment[],
  evidence: PairEvidence[]
): Array<{ memberIndices: number[]; edges: PairEvidence[] }> {
  const edgeMap = new Map<string, PairEvidence>();
  for (const e of evidence) {
    edgeMap.set(`${Math.min(e.a, e.b)}:${Math.max(e.a, e.b)}`, e);
  }
  const getEdge = (u: number, v: number) => edgeMap.get(`${Math.min(u, v)}:${Math.max(u, v)}`);

  const sortedEdges = [...evidence].sort((x, y) => y.score - x.score);
  const assignedGroup = new Map<number, number>();
  const groups: Array<{ memberIndices: number[]; anchorIdx: number }> = [];

  // Choose stronger completeness segment as initial anchor
  const anchorQuality = (idx: number) =>
    segments[idx].canonicalTokens.length +
    (segments[idx].hasSentenceEndPunct ? 2 : 0) -
    (segments[idx].abruptEnding ? 3 : 0);

  for (const e of sortedEdges) {
    const gA = assignedGroup.get(e.a);
    const gB = assignedGroup.get(e.b);

    if (gA === undefined && gB === undefined) {
      const gid = groups.length;
      const anchorIdx = anchorQuality(e.a) >= anchorQuality(e.b) ? e.a : e.b;
      groups.push({ memberIndices: [e.a, e.b], anchorIdx });
      assignedGroup.set(e.a, gid);
      assignedGroup.set(e.b, gid);
    } else if (gA !== undefined && gB === undefined) {
      const grp = groups[gA];
      // Guard: candidate e.b must directly match the group anchor AND >=50% of existing members
      const anchorEdge = getEdge(grp.anchorIdx, e.b);
      if (!anchorEdge || anchorEdge.score < 0.56) continue;
      let links = 0;
      for (const m of grp.memberIndices) {
        if (getEdge(m, e.b)) links++;
      }
      if (links >= Math.ceil(grp.memberIndices.length * 0.5)) {
        grp.memberIndices.push(e.b);
        assignedGroup.set(e.b, gA);
        if (anchorQuality(e.b) > anchorQuality(grp.anchorIdx)) {
          grp.anchorIdx = e.b;
        }
      }
    } else if (gB !== undefined && gA === undefined) {
      const grp = groups[gB];
      const anchorEdge = getEdge(grp.anchorIdx, e.a);
      if (!anchorEdge || anchorEdge.score < 0.56) continue;
      let links = 0;
      for (const m of grp.memberIndices) {
        if (getEdge(m, e.a)) links++;
      }
      if (links >= Math.ceil(grp.memberIndices.length * 0.5)) {
        grp.memberIndices.push(e.a);
        assignedGroup.set(e.a, gB);
        if (anchorQuality(e.a) > anchorQuality(grp.anchorIdx)) {
          grp.anchorIdx = e.a;
        }
      }
    }
    // Never blindly merge two distinct existing groups without full anchor-to-anchor & cross-link verification
  }

  return groups
    .map((g) => {
      const sortedMembers = [...g.memberIndices].sort(
        (x, y) => segments[x].start - segments[y].start
      );
      const grpEdges: PairEvidence[] = [];
      for (let i = 0; i < sortedMembers.length; i++) {
        for (let j = i + 1; j < sortedMembers.length; j++) {
          const ev = getEdge(sortedMembers[i], sortedMembers[j]);
          if (ev) grpEdges.push(ev);
        }
      }
      return { memberIndices: sortedMembers, edges: grpEdges };
    })
    .sort((a, b) => segments[a.memberIndices[0]].start - segments[b.memberIndices[0]].start);
}

/**
 * Step D — Compute completeness, redundancy, unique content, and Rules A–F recommendations.
 */
function scoreAndRankGroup(
  groupNumber: number,
  memberIndices: number[],
  edges: PairEvidence[],
  segments: CandidateSegment[],
  ignoredGroupIds: Set<string>
): DuplicateTakeGroup {
  const members = memberIndices.map((idx) => segments[idx]);
  const crossSpeaker = new Set(members.map((m) => m.speaker)).size > 1;
  const type2Count = edges.filter((e) => e.matchType === "type2").length;
  const matchType: DuplicateMatchType = type2Count > 0 ? "type2" : "type1";

  // Build richest reference sequence in the group (longest coherent member)
  const sortedByRichness = [...members].sort(
    (a, b) =>
      (b.abruptEnding ? 0 : 1) - (a.abruptEnding ? 0 : 1) ||
      b.contentTokens.length - a.contentTokens.length ||
      b.canonicalTokens.length - a.canonicalTokens.length
  );
  const referenceLine = sortedByRichness[0];

  // Score each take individually
  const rawTakes = members.map((seg, idx) => {
    const lcsToRef = orderedLcsLength(
      seg.canonicalTokens,
      referenceLine.canonicalTokens,
      seg.tokenIsDevanagari,
      referenceLine.tokenIsDevanagari
    );
    const coverageOfIntended =
      referenceLine.canonicalTokens.length > 0
        ? lcsToRef / referenceLine.canonicalTokens.length
        : 0;

    // Linguistic ending quality (independent of ASR punctuation alone)
    const lastPiece = seg.pieces[seg.pieces.length - 1];
    const isDevaSentenceEnd =
      !!lastPiece && isIndicPhoneticPiece(lastPiece) && lastPiece.hasSentenceEndPunct;
    const lastTok = seg.canonicalTokens[seg.canonicalTokens.length - 1] ?? "";
    let endingScore = 0.55;
    if (seg.hasSentenceEndPunct) endingScore += 0.35;
    if (!seg.hasIncompleteDash && !seg.hasEllipsis) endingScore += 0.1;
    if (isIncompleteTrailing(lastTok) && !isDevaSentenceEnd) endingScore -= 0.45;
    if (seg.hasIncompleteDash || seg.hasEllipsis) endingScore -= 0.45;
    endingScore = Math.max(0, Math.min(1, endingScore));

    // Duration & pacing coherence (avoids rewarding mangled ultra-short/run-on noise)
    const dur = Math.max(0.1, seg.end - seg.start);
    const secPerWord = dur / seg.words.length;
    const coherenceScore = secPerWord >= 0.12 && secPerWord <= 1.6 ? 0.9 : 0.55;

    // Raw ASR quality check (absence of Unicode U+FFFD issues)
    const hasUnicodeIssue = seg.words.some((w) => w.unicodeIssue === "replacement-char");
    const confidenceSignal = hasUnicodeIssue ? 0.55 : 0.95;

    const completeness = Number(
      Math.min(
        1,
        Math.max(
          0,
          coverageOfIntended * 0.48 +
            endingScore * 0.32 +
            coherenceScore * 0.12 +
            confidenceSignal * 0.08
        )
      ).toFixed(3)
    );

    const similarity = Number(
      (members.length <= 1
        ? 1
        : edges
            .filter((e) => e.a === memberIndices[idx] || e.b === memberIndices[idx])
            .reduce((max, e) => Math.max(max, e.score), 0)
      ).toFixed(3)
    );

    const isComplete =
      completeness >= 0.7 &&
      !seg.abruptEnding &&
      coverageOfIntended >= 0.78 &&
      seg.canonicalTokens.length >= 3;

    const completenessStatus: DuplicateTake["completenessStatus"] = isComplete
      ? "complete"
      : coverageOfIntended >= 0.65 && !seg.abruptEnding
        ? "partial"
        : "incomplete";

    return {
      seg,
      idx,
      completeness,
      similarity,
      isComplete,
      completenessStatus,
      coverageOfIntended,
    };
  });

  // Determine overall group detection confidence
  const avgEdge =
    edges.length > 0 ? edges.reduce((sum, e) => sum + e.score, 0) / edges.length : 0.6;
  const maxContentShared = edges.reduce((m, e) => Math.max(m, e.sharedContentCount), 0);
  const overallConfidence = Number(
    Math.min(
      1,
      avgEdge * 0.85 + (maxContentShared >= 3 ? 0.12 : 0.04) - (crossSpeaker ? 0.15 : 0)
    ).toFixed(3)
  );

  // Pick candidate benchmark keeper(s) before unique-token check
  const completeIndices = rawTakes.filter((t) => t.isComplete).map((t) => t.idx);

  // Determine tentative keeper: highest completeness, breaking ties within 0.02 in favor of the later take
  let benchmarkIdx =
    completeIndices.length > 0
      ? completeIndices.slice().sort((a, b) => {
          const diff = rawTakes[b].completeness - rawTakes[a].completeness;
          if (Math.abs(diff) > 0.02) return diff > 0 ? 1 : -1;
          if (b !== a) return b - a;
          return rawTakes[b].seg.words.length - rawTakes[a].seg.words.length;
        })[0]
      : rawTakes.slice().sort((a, b) => b.completeness - a.completeness || b.idx - a.idx)[0].idx;

  // A complete line said again straight away with only its last word changed
  // ("…का video बताया। | …का video दिखाया।") is a self-correction: the later
  // take wins even when the earlier one scores the same or a little higher.
  const correctedEarlier = new Map<number, number>();
  for (const a of rawTakes) {
    for (const b of rawTakes) {
      if (b.seg.start <= a.seg.start || !a.isComplete || !b.isComplete) continue;
      if (isCorrectedRepeat(a.seg, b.seg)) correctedEarlier.set(a.idx, b.idx);
    }
  }
  while (correctedEarlier.has(benchmarkIdx)) benchmarkIdx = correctedEarlier.get(benchmarkIdx)!;

  const benchmarkSeg = rawTakes[benchmarkIdx].seg;
  const benchmarkContentSet = new Set(benchmarkSeg.contentTokens);

  // Compute unique content tokens & redundancy per take
  const takesWithUnique = rawTakes.map((rt) => {
    const uniqueTokens: string[] = [];
    const uniqueWordIds: number[] = [];

    for (let k = 0; k < rt.seg.canonicalTokens.length; k++) {
      const tok = rt.seg.canonicalTokens[k];
      const tokDeva = rt.seg.tokenIsDevanagari[k];
      if (!isContentToken(tok)) continue;
      const inBenchmark =
        benchmarkContentSet.has(tok) ||
        benchmarkSeg.canonicalTokens.some((b, bIdx) => {
          const bDeva = benchmarkSeg.tokenIsDevanagari[bIdx];
          if (tokDeva !== bDeva) {
            return tokensMatchWithCrossScript(tok, tokDeva, b, bDeva);
          }
          if (isStopword(b)) return false;
          return (
            tokensRoughlyEqual(tok, b) ||
            (tok.length >= 4 && !/\d/.test(tok) && b.startsWith(tok) && b.length - tok.length <= 4)
          );
        });
      if (!inBenchmark) {
        if (!uniqueTokens.includes(tok)) uniqueTokens.push(tok);
        const wid = rt.seg.tokenToWordId[k];
        if (!uniqueWordIds.includes(wid)) uniqueWordIds.push(wid);
      }
    }

    const totalContent = Math.max(1, rt.seg.contentTokens.length);
    const coveredFraction = (totalContent - uniqueTokens.length) / totalContent;
    const redundancy = Number(
      Math.max(0, Math.min(1, coveredFraction * (rt.idx === benchmarkIdx ? 0.85 : 1))).toFixed(3)
    );

    return {
      ...rt,
      uniqueTokens,
      uniqueWordIds,
      redundancy,
      uniqueContentWarning:
        uniqueTokens.length > 0
          ? `Contains unique details not in recommended keeper: ${uniqueTokens.slice(0, 4).join(", ")}`
          : null,
    };
  });

  // Apply Recommendation Rules A–F cleanly
  const groupId = `dup-${takesWithUnique[0].seg.words[0].id}-${takesWithUnique[takesWithUnique.length - 1].seg.words[0].id}`;
  let groupStatus: GroupReviewStatus = ignoredGroupIds.has(groupId) ? "ignored" : "recommended";
  let recommendedKeeperId: string | null = null;
  const actions = new Map<number, { action: TakeRecommendedAction; reason: string }>();

  if (overallConfidence < 0.62 || crossSpeaker) {
    // Rule F / multi-speaker ambiguity -> manual review
    if (groupStatus !== "ignored") groupStatus = "manual-review";
    for (const rt of takesWithUnique) {
      actions.set(rt.idx, {
        action: "needs-review",
        reason: crossSpeaker
          ? "Spoken by different speakers — verify before removing either take."
          : "Moderate similarity confidence — review takes manually.",
      });
    }
  } else if (completeIndices.length === 0) {
    // Rule C -> All takes incomplete: do not pick automatic winner
    if (groupStatus !== "ignored") groupStatus = "manual-review";
    for (const rt of takesWithUnique) {
      actions.set(rt.idx, {
        action: "needs-review",
        reason: "All takes appear incomplete or restarted — choose which take to keep manually.",
      });
    }
  } else if (completeIndices.length >= 2) {
    // Rule B & Rule E: Multiple complete takes — keep the chosen keeper, remove near-identical complete/incomplete duplicates,
    // and send meaningfully different complete takes to needs-review.
    const keeperIdx = benchmarkIdx;
    const keeperSeg = takesWithUnique[keeperIdx].seg;

    for (const rt of takesWithUnique) {
      if (rt.idx === keeperIdx) {
        actions.set(rt.idx, {
          action: "keep",
          reason:
            "Most complete performance covering the full intended sentence with natural ending.",
        });
      } else if (correctedEarlier.has(rt.idx) && rt.idx < keeperIdx) {
        actions.set(rt.idx, {
          action: "remove",
          reason: `Self-correction: said again straight away with "${takesWithUnique[correctedEarlier.get(rt.idx)!].seg.words.at(-1)?.text ?? ""}" — Take ${keeperIdx + 1} is the corrected line.`,
        });
      } else if (rt.isComplete) {
        const simToKeeper =
          orderedLcsLength(
            rt.seg.canonicalTokens,
            keeperSeg.canonicalTokens,
            rt.seg.tokenIsDevanagari,
            keeperSeg.tokenIsDevanagari
          ) / Math.max(rt.seg.canonicalTokens.length, keeperSeg.canonicalTokens.length);
        // A shorter complete take whose every word is said again, in order,
        // by the keeper ("Welcome back to the channel." vs "Welcome back to
        // the channel everyone.") is covered too.
        const rtLen = rt.seg.canonicalTokens.length;
        const containedInKeeper =
          rtLen >= 3 &&
          keeperSeg.canonicalTokens.length > rtLen &&
          orderedLcsLength(
            rt.seg.canonicalTokens,
            keeperSeg.canonicalTokens,
            rt.seg.tokenIsDevanagari,
            keeperSeg.tokenIsDevanagari
          ) >=
            rtLen - (rtLen >= 10 ? 1 : 0);
        const essentiallyIdenticalDuplicate =
          rt.uniqueTokens.length === 0 && (simToKeeper >= 0.88 || containedInKeeper);

        if (essentiallyIdenticalDuplicate) {
          actions.set(rt.idx, {
            action: "remove",
            reason: `Redundant complete take covered by Take ${keeperIdx + 1} (${Math.round(simToKeeper * 100)}% overlap, no unique words).`,
          });
        } else {
          actions.set(rt.idx, {
            action: "needs-review",
            reason:
              rt.uniqueTokens.length > 0
                ? `Complete performance with unique content (${rt.uniqueTokens.slice(0, 3).join(", ")}) — review before removing.`
                : `Complete performance that differs from Take ${keeperIdx + 1} — review manually.`,
          });
        }
      } else if (rt.uniqueTokens.length > 0) {
        // Rule D: incomplete take still has unique words
        actions.set(rt.idx, {
          action: "needs-review",
          reason: `Incomplete phrasing, but contains unique terms (${rt.uniqueTokens.slice(0, 3).join(", ")}) — review before removing.`,
        });
      } else {
        actions.set(rt.idx, {
          action: "remove",
          reason: `Incomplete/redundant attempt covered by Take ${keeperIdx + 1}.`,
        });
      }
    }
    recommendedKeeperId = `${groupId}-t${keeperIdx + 1}`;
  } else {
    // Rule A: Exactly 1 complete take -> recommend keeper, suggest removing redundant takes lacking unique content
    const winnerIdx = completeIndices[0];
    recommendedKeeperId = `${groupId}-t${winnerIdx + 1}`;
    for (const rt of takesWithUnique) {
      if (rt.idx === winnerIdx) {
        actions.set(rt.idx, {
          action: "keep",
          reason:
            "Most complete performance covering the full intended sentence with natural ending.",
        });
      } else if (rt.uniqueTokens.length > 0) {
        // Rule D: preserve unique information
        actions.set(rt.idx, {
          action: "needs-review",
          reason: `Contains unique content (${rt.uniqueTokens.slice(0, 3).join(", ")}) missing from Take ${winnerIdx + 1} — review before removing.`,
        });
      } else {
        actions.set(rt.idx, {
          action: "remove",
          reason: rt.seg.abruptEnding
            ? `Incomplete/restarted attempt fully covered by Take ${winnerIdx + 1}.`
            : `Redundant earlier attempt covered by Take ${winnerIdx + 1}.`,
        });
      }
    }
  }

  // Far-apart repeats (an intro line said again at the end, a recurring
  // catch-phrase) are often intentional: list them for review instead of
  // removing them automatically.
  const keeperRt = recommendedKeeperId
    ? takesWithUnique.find((rt) => recommendedKeeperId === `${groupId}-t${rt.idx + 1}`)
    : undefined;
  if (keeperRt) {
    for (const rt of takesWithUnique) {
      const decision = actions.get(rt.idx);
      if (!decision || decision.action !== "remove") continue;
      const gapS =
        rt.seg.start > keeperRt.seg.end
          ? rt.seg.start - keeperRt.seg.end
          : keeperRt.seg.start - rt.seg.end;
      if (gapS > MAX_AUTO_REMOVE_GAP_S) {
        actions.set(rt.idx, {
          action: "needs-review",
          reason: `Said again ${formatGap(gapS)} apart — may be intentional, review before removing.`,
        });
      }
    }
  }

  const finalTakes: DuplicateTake[] = takesWithUnique.map((rt, pos) => {
    const decision = actions.get(rt.idx) ?? {
      action: "needs-review" as const,
      reason: "Review take manually.",
    };
    return {
      id: `${groupId}-t${pos + 1}`,
      groupId,
      indexInGroup: pos,
      wordIds: rt.seg.words.map((w) => w.id),
      start: rt.seg.start,
      end: rt.seg.end,
      speaker: rt.seg.speaker,
      text: rt.seg.text,
      canonicalTokens: rt.seg.canonicalTokens,
      scores: {
        similarity: rt.similarity,
        completeness: rt.completeness,
        redundancy: rt.redundancy,
        confidence: overallConfidence,
      },
      isComplete: rt.isComplete,
      abruptEnding: rt.seg.abruptEnding,
      completenessStatus: rt.completenessStatus,
      recommendedAction: decision.action,
      uniqueTokens: rt.uniqueTokens,
      uniqueWordIds: rt.uniqueWordIds,
      uniqueContentWarning: rt.uniqueContentWarning,
      explanation: decision.reason,
    };
  });

  const suggestedRemovalIds = finalTakes
    .filter((t) => t.recommendedAction === "remove")
    .map((t) => t.id);

  const hasUniqueContentWarning = finalTakes.some(
    (t) => t.uniqueTokens.length > 0 && t.recommendedAction !== "keep"
  );

  const keeperNum = finalTakes.findIndex((t) => t.id === recommendedKeeperId) + 1;
  const summary =
    matchType === "type1"
      ? `${finalTakes.length} near-identical takes`
      : `${finalTakes.length} related takes (partial / restarted)`;

  const explanation =
    groupStatus === "manual-review"
      ? crossSpeaker
        ? "Multiple speakers delivered similar lines — review manually."
        : completeIndices.length === 0
          ? "No single complete performance found — review all takes before cutting."
          : "Moderate match confidence — manual confirmation recommended."
      : keeperNum > 0
        ? `Take ${keeperNum} is the most complete performance; ${suggestedRemovalIds.length} redundant take${suggestedRemovalIds.length === 1 ? "" : "s"} suggested for removal.`
        : "Compare complete takes and choose which to keep.";

  return {
    id: groupId,
    groupNumber,
    matchType,
    takes: finalTakes,
    overallConfidence,
    status: groupStatus,
    recommendedKeeperId,
    suggestedRemovalIds,
    crossSpeaker,
    hasUniqueContentWarning,
    summary,
    explanation,
  };
}

export interface SafeCutPlan {
  wordIds: number[];
  expandedWordIds: number[];
  cutRanges: Array<{ start: number; end: number }>;
  warnings: string[];
  brokenSentenceCount: number;
}

const SAFE_SENTENCE_END_RE = /[.!?।॥…]$/;
const SAFE_SILENCE_GAP_S = 0.35;

/** True when the ascending array holds a value strictly inside (lo, hi). */
function hasValueInOpenRange(sorted: number[], lo: number, hi: number): boolean {
  let left = 0;
  let right = sorted.length;
  while (left < right) {
    const mid = (left + right) >> 1;
    if (sorted[mid] <= lo) left = mid + 1;
    else right = mid;
  }
  return left < sorted.length && sorted[left] < hi;
}

/**
 * Verify that remaining active words after applying `plannedCutWordIds` do not
 * leave orphaned 1-2 word incomplete fragments adjacent to a cut.
 */
export function validateNoBrokenSentences(
  words: Word[],
  plannedCutWordIds: Set<number>
): { brokenSentenceCount: number; warnings: string[] } {
  // Single pass over `words` (transcript order) so this stays O(n log n) on
  // long recordings: it runs on the main thread on every edit.
  const remaining: Word[] = [];
  /** cutBefore[k]: a planned-cut word sits between remaining[k - 1] and remaining[k]. */
  const cutBefore: boolean[] = [];
  const cutEnds: number[] = [];
  const cutStarts: number[] = [];
  let sawCut = false;
  for (const w of words) {
    if (w.deleted) continue;
    if (plannedCutWordIds.has(w.id)) {
      sawCut = true;
      cutEnds.push(w.end);
      cutStarts.push(w.start);
      continue;
    }
    cutBefore.push(remaining.length > 0 && sawCut);
    remaining.push(w);
    sawCut = false;
  }
  if (remaining.length === 0) return { brokenSentenceCount: 0, warnings: [] };
  cutEnds.sort((a, b) => a - b);
  cutStarts.sort((a, b) => a - b);

  const warnings: string[] = [];
  let brokenSentenceCount = 0;

  let spanStart = 0;
  for (let i = 0; i < remaining.length; i++) {
    const isLast = i === remaining.length - 1;
    const rawGapAfter = isLast ? 0 : remaining[i + 1].start - remaining[i].end;
    const hasCutBetween = !isLast && cutBefore[i + 1];
    const gapAfter = hasCutBetween ? 0 : rawGapAfter;
    const speakerChanged = !isLast && remaining[i + 1].speaker !== remaining[i].speaker;
    const hasPunct = SAFE_SENTENCE_END_RE.test(remaining[i].text.trim());

    if (isLast || hasPunct || gapAfter >= PAUSE_SPLIT_S || speakerChanged) {
      const span = remaining.slice(spanStart, i + 1);
      const lastTok = span[span.length - 1].text.trim();
      const endsCleanly = SAFE_SENTENCE_END_RE.test(lastTok);
      if (span.length <= 2 && !endsCleanly) {
        const spanFirstId = span[0].id;
        const spanLastId = span[span.length - 1].id;
        const touchesCut =
          plannedCutWordIds.has(spanFirstId - 1) ||
          plannedCutWordIds.has(spanLastId + 1) ||
          hasValueInOpenRange(cutEnds, span[0].start - 0.4, span[0].start + 0.4) ||
          hasValueInOpenRange(
            cutStarts,
            span[span.length - 1].end - 0.4,
            span[span.length - 1].end + 0.4
          );
        if (touchesCut) {
          brokenSentenceCount++;
          warnings.push(
            `Short fragment remaining near cut: "${span.map((w) => w.text).join(" ")}"`
          );
        }
      }
      spanStart = i + 1;
    }
  }

  return { brokenSentenceCount, warnings };
}

function isAllStopwords(wordText: string): boolean {
  const piece = normalizeWordForComparison(wordText, 0, 0);
  return piece.canonicalTokens.length > 0 && piece.canonicalTokens.every((t) => isStopword(t));
}

/**
 * Plan safe, silence-aligned cuts for duplicate takes:
 * 1. Groups contiguous duplicate word IDs in the active timeline.
 * 2. Expands cut boundaries to absorb dangling 1-2 word incomplete starters/tails
 *    up to the nearest sentence punctuation or silence gap (>= 0.35s), without
 *    ever crossing into `protectedWordIds` (e.g. kept best takes).
 * 3. Aligns cut timestamps to adjacent silent gaps (>= 0.08s) when available.
 */
export function planSafeDuplicateCuts(
  words: Word[],
  candidateWordIds: number[],
  protectedWordIds: Set<number> = new Set()
): SafeCutPlan {
  const active = words.filter((w) => !w.deleted);
  if (active.length === 0 || candidateWordIds.length === 0) {
    return {
      wordIds: [],
      expandedWordIds: [],
      cutRanges: [],
      warnings: [],
      brokenSentenceCount: 0,
    };
  }

  const rawSet = new Set(candidateWordIds.filter((id) => !protectedWordIds.has(id)));
  const marked = active.map((w) => rawSet.has(w.id));

  // Build contiguous spans of marked indices
  const spans: Array<{ startIdx: number; endIdx: number }> = [];
  let idx = 0;
  while (idx < marked.length) {
    if (!marked[idx]) {
      idx++;
      continue;
    }
    const startIdx = idx;
    while (idx + 1 < marked.length && marked[idx + 1]) idx++;
    spans.push({ startIdx, endIdx: idx });
    idx++;
  }

  // Expand each span across dangling <=2-word fragments up to sentence/silence boundary
  const expandedWordIds: number[] = [];
  for (const span of spans) {
    // Expand left
    let leftCandidate = span.startIdx;
    let leftSteps = 0;
    while (leftCandidate > 0 && leftSteps < 2) {
      const prevIdx = leftCandidate - 1;
      const prevWord = active[prevIdx];
      const currWord = active[leftCandidate];
      const gap = currWord.start - prevWord.end;
      if (
        protectedWordIds.has(prevWord.id) ||
        marked[prevIdx] ||
        gap >= SAFE_SILENCE_GAP_S ||
        prevWord.speaker !== currWord.speaker ||
        SAFE_SENTENCE_END_RE.test(prevWord.text.trim())
      ) {
        break;
      }
      if (!isAllStopwords(prevWord.text)) {
        // A single stray word stranded between a finished sentence and the
        // cut ("…ट्रांस्क्रिप्ट करेगा। लेगा [retake]") goes with the cut.
        // Any other content word stops the expansion.
        const strandedAfterSentence =
          leftSteps === 0 &&
          (prevIdx === 0 || SAFE_SENTENCE_END_RE.test(active[prevIdx - 1].text.trim()));
        if (strandedAfterSentence) leftCandidate = prevIdx;
        break;
      }
      leftCandidate = prevIdx;
      leftSteps++;
    }
    // Only commit left expansion if we actually reached a clean boundary (start, silence, punct, speaker switch)
    if (leftCandidate < span.startIdx) {
      const boundaryReached =
        leftCandidate === 0 ||
        active[leftCandidate].start - active[leftCandidate - 1].end >= SAFE_SILENCE_GAP_S ||
        active[leftCandidate].speaker !== active[leftCandidate - 1].speaker ||
        SAFE_SENTENCE_END_RE.test(active[leftCandidate - 1].text.trim());
      if (boundaryReached) {
        for (let k = leftCandidate; k < span.startIdx; k++) {
          marked[k] = true;
          expandedWordIds.push(active[k].id);
        }
        span.startIdx = leftCandidate;
      }
    }

    // Expand right
    let rightCandidate = span.endIdx;
    let rightSteps = 0;
    while (rightCandidate < active.length - 1 && rightSteps < 2) {
      const nextIdx = rightCandidate + 1;
      const currWord = active[rightCandidate];
      const nextWord = active[nextIdx];
      const gap = nextWord.start - currWord.end;
      if (
        protectedWordIds.has(nextWord.id) ||
        marked[nextIdx] ||
        gap >= SAFE_SILENCE_GAP_S ||
        nextWord.speaker !== currWord.speaker ||
        SAFE_SENTENCE_END_RE.test(currWord.text.trim()) ||
        !isAllStopwords(nextWord.text)
      ) {
        break;
      }
      rightCandidate = nextIdx;
      rightSteps++;
    }
    if (rightCandidate > span.endIdx) {
      const boundaryReached =
        rightCandidate === active.length - 1 ||
        active[rightCandidate + 1].start - active[rightCandidate].end >= SAFE_SILENCE_GAP_S ||
        active[rightCandidate + 1].speaker !== active[rightCandidate].speaker ||
        SAFE_SENTENCE_END_RE.test(active[rightCandidate].text.trim());
      if (boundaryReached) {
        for (let k = span.endIdx + 1; k <= rightCandidate; k++) {
          marked[k] = true;
          expandedWordIds.push(active[k].id);
        }
        span.endIdx = rightCandidate;
      }
    }
  }

  // Re-merge any overlapping spans & collect final wordIds + silence-aligned TimeRanges
  const finalWordIds: number[] = [];
  const cutRanges: Array<{ start: number; end: number }> = [];
  let k = 0;
  while (k < active.length) {
    if (!marked[k]) {
      k++;
      continue;
    }
    const s = k;
    while (k + 1 < active.length && marked[k + 1]) k++;
    const e = k;
    for (let j = s; j <= e; j++) finalWordIds.push(active[j].id);

    const gapBefore = s > 0 ? active[s].start - active[s - 1].end : 0;
    const gapAfter = e < active.length - 1 ? active[e + 1].start - active[e].end : 0;
    const start =
      gapBefore >= 0.08
        ? Number((active[s].start - Math.min(0.05, gapBefore / 2)).toFixed(3))
        : active[s].start;
    const end =
      gapAfter >= 0.08
        ? Number((active[e].end + Math.min(0.05, gapAfter / 2)).toFixed(3))
        : active[e].end;
    cutRanges.push({ start, end });
    k++;
  }

  const finalSet = new Set(finalWordIds);
  const { brokenSentenceCount, warnings } = validateNoBrokenSentences(words, finalSet);

  // Junction check: warn if the kept word right before a cut and the kept word right after it share the same canonical token
  let spanCursor = 0;
  while (spanCursor < active.length) {
    if (!marked[spanCursor]) {
      spanCursor++;
      continue;
    }
    const s = spanCursor;
    while (spanCursor + 1 < active.length && marked[spanCursor + 1]) spanCursor++;
    const e = spanCursor;
    if (s > 0 && e < active.length - 1 && !marked[s - 1] && !marked[e + 1]) {
      const beforePiece = normalizeWordForComparison(active[s - 1].text, s - 1, active[s - 1].id);
      const afterPiece = normalizeWordForComparison(active[e + 1].text, e + 1, active[e + 1].id);
      const tokBefore = beforePiece.canonicalTokens[beforePiece.canonicalTokens.length - 1];
      const tokAfter = afterPiece.canonicalTokens[0];
      if (tokBefore && tokAfter && tokBefore === tokAfter) {
        warnings.push(
          `Repeated word at cut boundary: "${active[s - 1].text}" | "${active[e + 1].text}"`
        );
      }
    }
    spanCursor++;
  }

  return {
    wordIds: finalWordIds,
    expandedWordIds,
    cutRanges,
    warnings,
    brokenSentenceCount,
  };
}

export interface ConfirmedDuplicateGroupEntry {
  group: DuplicateTakeGroup;
  bestTake: DuplicateTake;
  duplicates: DuplicateTake[];
}

export interface DuplicateRemovalPlan {
  confirmedGroups: ConfirmedDuplicateGroupEntry[];
  reviewGroups: DuplicateTakeGroup[];
  takesToRemove: DuplicateTake[];
  plan: SafeCutPlan;
}

/**
 * Pure removal-selection and safe-cut planner shared by the Duplicate Takes panel
 * and the toolbar badge so UI counts, panel rows, and bulk removal stay in sync.
 */
export interface DuplicateRemovalSelection {
  confirmedGroups: ConfirmedDuplicateGroupEntry[];
  reviewGroups: DuplicateTakeGroup[];
  takesToRemove: DuplicateTake[];
  /** Active word IDs of the takes to remove, before safe-cut expansion. */
  wordIds: number[];
  /** Words of kept / needs-review takes that a cut must never touch. */
  protectedWordIds: Set<number>;
}

/**
 * The one number every Duplicate Takes badge shows: takes still to remove,
 * or, when none are left, groups that need review. It matches the panel
 * headline ("17 duplicate takes found"), so all counts agree.
 */
export function duplicateBadgeCount(words: Word[], analysis: DuplicateTakeAnalysis | null): number {
  const { takesToRemove, reviewGroups } = selectDuplicateRemoval(words, analysis);
  return takesToRemove.length > 0 ? takesToRemove.length : reviewGroups.length;
}

/**
 * Which groups to show and which takes to remove, without planning cuts.
 * Cheap enough for the toolbar badge; the panel uses `planDuplicateRemoval`.
 */
export function selectDuplicateRemoval(
  words: Word[],
  analysis: DuplicateTakeAnalysis | null
): DuplicateRemovalSelection {
  const wordDeletedSet = new Set<number>();
  for (const w of words) {
    if (w.deleted) wordDeletedSet.add(w.id);
  }

  const allGroups = (analysis?.groups ?? []).filter((g) => g.status !== "ignored");
  const confirmedGroups: ConfirmedDuplicateGroupEntry[] = [];
  const reviewGroups: DuplicateTakeGroup[] = [];
  const takesToRemove: DuplicateTake[] = [];
  const wordIds: number[] = [];
  const seenWordIds = new Set<number>();

  for (const group of allGroups) {
    if (group.status === "manual-review" || !group.recommendedKeeperId) {
      reviewGroups.push(group);
      continue;
    }
    const bestTake = group.takes.find((t) => t.id === group.recommendedKeeperId) ?? null;
    const activeDuplicates = group.takes.filter(
      (t) => t.recommendedAction === "remove" && t.wordIds.some((id) => !wordDeletedSet.has(id))
    );
    if (bestTake && activeDuplicates.length > 0) {
      confirmedGroups.push({ group, bestTake, duplicates: activeDuplicates });
      for (const dup of activeDuplicates) {
        takesToRemove.push(dup);
        for (const wid of dup.wordIds) {
          if (!wordDeletedSet.has(wid) && !seenWordIds.has(wid)) {
            seenWordIds.add(wid);
            wordIds.push(wid);
          }
        }
      }
    } else if (group.takes.some((t) => t.recommendedAction === "needs-review")) {
      reviewGroups.push(group);
    }
  }

  const protectedWordIds = new Set<number>();
  // Words waiting for review are never cut as a side effect of another cut.
  for (const group of reviewGroups) {
    for (const t of group.takes) {
      for (const wid of t.wordIds) protectedWordIds.add(wid);
    }
  }
  for (const item of confirmedGroups) {
    for (const wid of item.bestTake.wordIds) protectedWordIds.add(wid);
    for (const t of item.group.takes) {
      if (t.recommendedAction === "keep" || t.recommendedAction === "needs-review") {
        for (const wid of t.wordIds) protectedWordIds.add(wid);
      }
    }
  }

  return {
    confirmedGroups,
    reviewGroups,
    takesToRemove,
    wordIds,
    protectedWordIds,
  };
}

export function planDuplicateRemoval(
  words: Word[],
  analysis: DuplicateTakeAnalysis | null
): DuplicateRemovalPlan {
  const { confirmedGroups, reviewGroups, takesToRemove, wordIds, protectedWordIds } =
    selectDuplicateRemoval(words, analysis);
  const plan = withLanguageProfile(analysis?.language, () =>
    planSafeDuplicateCuts(words, wordIds, protectedWordIds)
  );
  return {
    confirmedGroups,
    reviewGroups,
    takesToRemove,
    plan,
  };
}

// ===========================================================================
// Adjacent restart detection
//
// Long unpunctuated runs (common in Hinglish WhisperX output) can't be cut
// into takes at sentence ends, and splitting where a content word repeats lands
// in the middle of a take ("…में | तुम्हें option…"). A restart is detected
// directly instead: the speaker says words[i…], stops, and starts again at
// words[j…] with the same opening words. Everything in [i, j) was abandoned
// when its content is said again right after j.
// ===========================================================================

/** How far back (in words) a restart may reach for the attempt it repeats. */
const MAX_RESTART_DISTANCE_WORDS = 30;
/** Words after the restart in which an abandoned attempt's content must reappear. */
const RESTART_COVERAGE_SLACK_WORDS = 12;
/**
 * Self-correction ("यह सारी चीज़े → यह सारी लैंग्वेज़"): a short attempt that
 * stops right on the one word the speaker then replaces.
 */
const SELF_FIX_MAX_ATTEMPT_WORDS = 4;
/**
 * Words that join two clauses. An attempt ending on one ("…set करें और",
 * "…करूंगा और फिर") was finished and followed by a parallel sentence
 * ("मैं आपको बताऊंगा कि camera… और मैं आपको बताऊंगा कि lighting…"), not
 * abandoned.
 */
const isClauseJoiner = (key: string): boolean => activeProfile.clauseJoiners.has(key);

/** Negations (canonical keys) in every supported language. */
const NEGATION_KEYS: ReadonlySet<string> = new Set(
  [
    "नहीं",
    "nahi",
    "nahin",
    "na",
    "ना",
    "नाही",
    "نہیں",
    "نا",
    "not",
    "no",
    "nicht",
    "kein",
    "pas",
    "non",
    "nao",
    "não",
    "inte",
    "ej",
    "不",
    "没",
    "没有",
  ].flatMap((w) => normalizeWordForComparison(w, 0, 0).canonicalTokens.join("") || w)
);
const isNegation = (key: string): boolean => NEGATION_KEYS.has(key);

/**
 * Number scale words ("hundred", "thousand", "lakh", "crore") in each
 * supported language. Spoken years and amounts share their opening words
 * ("nineteen hundred seventy-eight … nineteen hundred seventies", Telugu
 * "పందొమ్మిది వందల డెబ్బై ఎనిమిది … పందొమ్మిది వందల డెబ్బైల"), so a repeat
 * that opens with one is a second number, not a restart. Words shorter than
 * three letters once canonical (Hindi सौ = "so") are left out: they collide
 * with common words.
 */
const RAW_NUMBER_SCALE_WORDS = [
  "hundred",
  "thousand",
  "million",
  "billion",
  "lakh",
  "lakhs",
  "crore",
  "crores",
  "हज़ार",
  "हजार",
  "लाख",
  "करोड़",
  "करोड",
  "कोटी",
  "হাজার",
  "লাখ",
  "কোটি",
  "হাজাৰ",
  "நூறு",
  "நூற்று",
  "ஆயிரம்",
  "ஆயிரத்து",
  "லட்சம்",
  "கோடி",
  "వంద",
  "వందల",
  "వేయి",
  "వేల",
  "లక్ష",
  "లక్షల",
  "కోటి",
  "కోట్ల",
  "ನೂರು",
  "ಸಾವಿರ",
  "ಲಕ್ಷ",
  "ಕೋಟಿ",
  "നൂറ്",
  "ആയിരം",
  "ലക്ഷം",
  "കോടി",
  "હજાર",
  "લાખ",
  "કરોડ",
  "ਹਜ਼ਾਰ",
  "ਲੱਖ",
  "ਕਰੋੜ",
];
/**
 * Ordinals ("fifth", "ninth") in each supported language, written in each
 * script: "came fifth … came ninth" is two results, not a retake. Words that
 * double as common words (Hindi पहले "before", Tamil முதல் "from") are left out.
 */
const RAW_ORDINAL_WORDS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
  "पहला",
  "दूसरा",
  "दूसरे",
  "दूसरी",
  "तीसरा",
  "तीसरे",
  "तीसरी",
  "चौथा",
  "चौथे",
  "पाँचवाँ",
  "पांचवां",
  "पाँचवें",
  "पांचवें",
  "छठा",
  "छठे",
  "सातवाँ",
  "सातवें",
  "आठवाँ",
  "आठवें",
  "नौवाँ",
  "नौवें",
  "दसवाँ",
  "दसवें",
  "पहिला",
  "दुसरा",
  "तिसरा",
  "पाचवा",
  "सहावा",
  "सातवा",
  "आठवा",
  "नववा",
  "दहावा",
  "प्रथम",
  "द्वितीय",
  "तृतीय",
  "चतुर्थ",
  "पञ्चम",
  "पंचम",
  "षष्ठ",
  "सप्तम",
  "अष्टम",
  "नवम",
  "दशम",
  "প্রথম",
  "দ্বিতীয়",
  "তৃতীয়",
  "চতুর্থ",
  "পঞ্চম",
  "ষষ্ঠ",
  "সপ্তম",
  "অষ্টম",
  "নবম",
  "দশম",
  "ପ୍ରଥମ",
  "ଦ୍ୱିତୀୟ",
  "ତୃତୀୟ",
  "ଚତୁର୍ଥ",
  "ପଞ୍ଚମ",
  "ଷଷ୍ଠ",
  "ସପ୍ତମ",
  "ଅଷ୍ଟମ",
  "ନବମ",
  "ଦଶମ",
  "இரண்டாவது",
  "மூன்றாவது",
  "நான்காவது",
  "ஐந்தாவது",
  "ஆறாவது",
  "ஏழாவது",
  "எட்டாவது",
  "ஒன்பதாவது",
  "பத்தாவது",
  "మొదటి",
  "రెండవ",
  "మూడవ",
  "నాలుగవ",
  "ఐదవ",
  "ఆరవ",
  "ఏడవ",
  "ఎనిమిదవ",
  "తొమ్మిదవ",
  "పదవ",
  "ಮೊದಲ",
  "ಎರಡನೇ",
  "ಮೂರನೇ",
  "ನಾಲ್ಕನೇ",
  "ಐದನೇ",
  "ಆರನೇ",
  "ಏಳನೇ",
  "ಎಂಟನೇ",
  "ಒಂಬತ್ತನೇ",
  "ಹತ್ತನೇ",
  "ഒന്നാം",
  "രണ്ടാം",
  "മൂന്നാം",
  "നാലാം",
  "അഞ്ചാം",
  "ആറാം",
  "ഏഴാം",
  "എട്ടാം",
  "ഒമ്പതാം",
  "പത്താം",
  "પહેલો",
  "બીજો",
  "ત્રીજો",
  "ચોથો",
  "પાંચમો",
  "છઠ્ઠો",
  "સાતમો",
  "આઠમો",
  "નવમો",
  "દસમો",
  "ਪਹਿਲਾ",
  "ਦੂਜਾ",
  "ਤੀਜਾ",
  "ਚੌਥਾ",
  "ਪੰਜਵਾਂ",
  "ਛੇਵਾਂ",
  "ਸੱਤਵਾਂ",
  "ਅੱਠਵਾਂ",
  "ਨੌਵਾਂ",
  "ਦਸਵਾਂ",
];
const NUMBER_SCALE_KEYS: readonly string[] = [
  ...new Set(
    RAW_NUMBER_SCALE_WORDS.map((w) => canonicalizePhoneticToken(w)).filter((k) => k.length >= 3)
  ),
];
const ORDINAL_KEYS: ReadonlySet<string> = new Set(
  RAW_ORDINAL_WORDS.map((w) => canonicalizePhoneticToken(w)).filter((k) => k.length >= 3)
);

/** A digit, an ordinal, or a number scale word ("lakh", "వందల"). */
function isNumberToken(text: string, key: string): boolean {
  if (/\p{Nd}/u.test(text)) return true;
  if (ORDINAL_KEYS.has(key)) return true;
  // Inflected forms ("వందల", "ஆயிரத்து") start with the scale word's key.
  return NUMBER_SCALE_KEYS.some((k) => key === k || (k.length >= 4 && key.startsWith(k)));
}

function isNumberWord(w: RestartWord): boolean {
  return isNumberToken(w.word.text, w.key);
}

interface RestartWord {
  word: Word;
  key: string;
  isDeva: boolean;
  isContent: boolean;
  endsSentence: boolean;
  /** Trails off ("…", "—"): the speaker broke off here. */
  breaksOff: boolean;
}

interface RestartPair {
  /** Index (in active words) where the abandoned attempt starts. */
  i: number;
  /** Index where the restart begins. */
  j: number;
  /** Fraction of the abandoned attempt matched by the restart. */
  similarity: number;
  remove: boolean;
  /** The attempt ended a sentence or a clause joined to a parallel one. */
  finished: boolean;
  /** Content words of the attempt that were swapped for others (self-corrections). */
  swapped: string[];
  /**
   * Where the removable part of the attempt ends, when it is shorter than
   * [i, j): the re-said opening is removed and the rest is left for review.
   */
  attemptEnd?: number;
  /** "tail": words left between a removed retake and its restart (review only). */
  kind?: "tail";
}

function toRestartWords(active: Word[]): RestartWord[] {
  return active.map((w, idx) => {
    const piece = normalizeWordForComparison(w.text, idx, w.id);
    const key = piece.canonicalTokens.join("");
    return {
      word: w,
      key,
      isDeva: isIndicPhoneticPiece(piece),
      isContent:
        piece.canonicalTokens.length > 0 &&
        piece.canonicalTokens.some((t) => isContentToken(t)) &&
        (key.length >= 2 || piece.script === "CJK"),
      endsSentence: piece.hasSentenceEndPunct,
      breaksOff: piece.hasEllipsis || piece.hasIncompleteDash,
    };
  });
}

function restartWordsMatch(a: RestartWord, b: RestartWord): boolean {
  if (!a.key || !b.key) return false;
  if (a.key === b.key) return true;
  // Same script: short words one letter apart are usually different
  // inflections ("लड़के" / "लड़की", "this" / "these"), not ASR noise.
  if (a.isDeva === b.isDeva) {
    if (Math.min(a.key.length, b.key.length) < 6) return false;
    // Same stem, different final vowel: an inflection ("larake" / "laraki").
    if (a.key.replace(/[aeiou]+$/, "") === b.key.replace(/[aeiou]+$/, "")) return false;
  }
  return tokensMatchWithCrossScript(a.key, a.isDeva, b.key, b.isDeva);
}

/** LCS over words, returning the matched length and how many matches are content words. */
function restartLcs(a: RestartWord[], b: RestartWord[]): { length: number; content: number } {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return { length: 0, content: 0 };
  const len: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  const con: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let x = 1; x <= m; x++) {
    for (let y = 1; y <= n; y++) {
      if (restartWordsMatch(a[x - 1], b[y - 1])) {
        len[x][y] = len[x - 1][y - 1] + 1;
        con[x][y] = con[x - 1][y - 1] + (a[x - 1].isContent ? 1 : 0);
      } else if (len[x - 1][y] >= len[x][y - 1]) {
        len[x][y] = len[x - 1][y];
        con[x][y] = con[x - 1][y];
      } else {
        len[x][y] = len[x][y - 1];
        con[x][y] = con[x][y - 1];
      }
    }
  }
  return { length: len[m][n], content: con[m][n] };
}

/** Words a trailing-off attempt may leave unsaid after its re-said opening. */
const HANGING_TAIL_MAX_WORDS = 4;
/** Re-said words needed before such a tail can go with the attempt. */
const HANGING_TAIL_MIN_RESAID = 5;
/**
 * Conjunctions that open a clause and can't end one ("क्योंकि", "कि",
 * "because"). An attempt that stops on one was cut off mid-thought.
 */
const HANGING_SUBORDINATORS: ReadonlySet<string> = new Set(
  [
    "क्योंकि",
    "क्यूंकि",
    "कि",
    "की",
    "kyonki",
    "kyunki",
    "because",
    "that",
    "porque",
    "parce",
    "weil",
    "dass",
    "eftersom",
    "کیونکہ",
    "کہ",
  ].map((w) => normalizeWordForComparison(w, 0, 0).canonicalTokens.join("") || w)
);

/**
 * Two short same-script words that differ only in their vowels and start with
 * one ("एप" / "अप" / "ऐप" for "app"). Only used for words in the same spot of
 * an attempt and its retake.
 */
function shortVowelVariant(a: RestartWord, b: RestartWord): boolean {
  if (!a.key || !b.key || a.isDeva !== b.isDeva || a.key === b.key) return false;
  if (Math.max(a.key.length, b.key.length) > 3) return false;
  if (!/^[aeiou]/.test(a.key) || !/^[aeiou]/.test(b.key)) return false;
  const sa = consonantSkeleton(a.key);
  return sa.length >= 1 && sa === consonantSkeleton(b.key);
}

/** Longest scrap that can be cut for echoing an earlier cut attempt. */
const ECHO_MAX_WORDS = 4;
/** How far back (in words) the earlier cut attempt may start. */
const ECHO_LOOKBACK_WORDS = 60;

/**
 * [i, j) is a short scrap (2–4 words) whose words all repeat, in order, the
 * opening of an attempt already marked for removal shortly before, with at
 * least one content word among them.
 */
function echoesRemovedAttempt(
  rw: RestartWord[],
  i: number,
  j: number,
  pairs: RestartPair[]
): boolean {
  const scrap = rw.slice(i, j);
  if (scrap.length < 2 || scrap.length > ECHO_MAX_WORDS) return false;
  if (!scrap.some((w) => w.isContent)) return false;
  if (scrap.slice(0, -1).some((w) => w.endsSentence)) return false;
  return pairs.some((p) => {
    if (!p.remove || p.kind === "tail" || p.j > i || i - p.i > ECHO_LOOKBACK_WORDS) return false;
    const earlier = rw.slice(p.i, p.attemptEnd ?? p.j);
    // The earlier attempt may open with a lead-in ("और इसमें…").
    for (let s = 0; s <= 1 && s < earlier.length; s++) {
      if (earlier.length - s < scrap.length) break;
      if (scrap.every((w, k) => restartWordsMatch(w, earlier[s + k]))) return true;
    }
    return false;
  });
}

/** Was this attempt word said again in the restart window? */
function wordSaidAgain(w: RestartWord, coverage: RestartWord[]): boolean {
  return coverage.some(
    (c) =>
      restartWordsMatch(w, c) ||
      // A word cut off mid-way ("एडिट—" before "एडिटिंग") counts as said.
      (w.key.length >= 3 && c.key.startsWith(w.key) && c.key.length - w.key.length <= 4)
  );
}

/** Minimum words / content words for a re-said opening to be cut on its own. */
const RETAKE_PREFIX_MIN_WORDS = 5;
const RETAKE_PREFIX_MIN_CONTENT = 3;
const RETAKE_TAIL_MAX_WORDS = 10;

/**
 * Length of the longest opening of `attempt` that is a full retake of what
 * follows the restart at `j` (every content word said again, in order), when
 * the words after it form a short tail. 0 when there is none.
 */
function removableRetakePrefix(
  rw: RestartWord[],
  attempt: RestartWord[],
  j: number,
  coverage: RestartWord[]
): number {
  const coverageEnd = Math.min(rw.length, j + coverage.length);
  for (let q = attempt.length - 1; q >= RETAKE_PREFIX_MIN_WORDS; q--) {
    if (attempt.length - q > RETAKE_TAIL_MAX_WORDS) break;
    // End the cut on the last re-said word: a trailing "और" / "and" that is
    // not said again belongs with the words that follow it.
    let end = q;
    while (
      end > RETAKE_PREFIX_MIN_WORDS &&
      !attempt[end - 1].isContent &&
      !wordSaidAgain(attempt[end - 1], coverage)
    ) {
      end--;
    }
    const prefix = attempt.slice(0, end);
    if (prefix.filter((w) => w.isContent).length < RETAKE_PREFIX_MIN_CONTENT) continue;
    // A later copy of the whole prefix, said in one go: every word in order,
    // with at most one extra word and (for long prefixes) one dropped
    // function word. Scattered matches across several fragments don't count.
    for (let start = j; start < coverageEnd; start++) {
      if (!restartWordsMatch(prefix[0], rw[start])) continue;
      const copyEnd = matchContiguousCopy(prefix, rw, start, coverageEnd);
      if (copyEnd < 0) continue;
      // The later copy must carry on past the re-said words. If it stops
      // there ("…use करना | और अगर…") the later copy is the abandoned one
      // and the earlier, longer take is the keeper.
      const after = rw[copyEnd];
      const lastOfCopy = rw[copyEnd - 1];
      if (!after || lastOfCopy.endsSentence || lastOfCopy.breaksOff || isClauseJoiner(after.key)) {
        continue;
      }
      // Split only where the two takes really part ways.
      if (end < attempt.length && restartWordsMatch(attempt[end], after)) continue;
      if (attempt[attempt.length - 1].endsSentence) return 0;
      // A one- or two-word scrap left before the restart ("…जो आपके | video को
      // | मैं एक ये app…") is part of the abandoned attempt, not a line of
      // its own: keeping it strands it between the cut and the retake.
      const tail = attempt.slice(end);
      if (tail.length <= 2 && tail.filter((w) => w.isContent).length <= 1) return attempt.length;
      return end;
    }
  }
  return 0;
}

/** End index (exclusive) of a near-verbatim copy of `phrase` starting at `start`, or -1. */
function matchContiguousCopy(
  phrase: RestartWord[],
  rw: RestartWord[],
  start: number,
  limit: number
): number {
  let m = start;
  let insertions = 0;
  let deletions = 0;
  const maxDeletions = phrase.length >= 8 ? 1 : 0;
  for (let p = 0; p < phrase.length; p++) {
    if (m < limit && restartWordsMatch(phrase[p], rw[m])) {
      m++;
      continue;
    }
    if (insertions < 1 && m + 1 < limit && restartWordsMatch(phrase[p], rw[m + 1])) {
      insertions++;
      m += 2;
      continue;
    }
    // Only an interior function word may be missing from the copy.
    if (!phrase[p].isContent && deletions < maxDeletions && p > 0 && p < phrase.length - 1) {
      deletions++;
      continue;
    }
    return -1;
  }
  return m;
}

/**
 * One- to three-word false starts set off by a pause or punctuation and then
 * said again at the start of a longer phrase: "So. | So today we…",
 * "In this | in this video I…", "तो… तो आज हम…". Without the pause a repeated
 * word is usually deliberate ("बहुत बहुत धन्यवाद", "very very good").
 */
function findShortFalseStarts(rw: RestartWord[]): RestartPair[] {
  const out: RestartPair[] = [];
  const n = rw.length;
  const gapBefore = (k: number) => (k <= 0 ? Infinity : rw[k].word.start - rw[k - 1].word.end);
  for (let j = 1; j < n; j++) {
    for (let len = Math.min(3, j); len >= 1; len--) {
      const i = j - len;
      const fragment = rw.slice(i, j);
      const last = fragment[len - 1];
      const speaker = fragment[0].word.speaker;
      if (rw[j].word.speaker !== speaker || fragment.some((w) => w.word.speaker !== speaker))
        continue;
      // Started fresh: first word of the recording, after a sentence end or a pause.
      const prev = i > 0 ? rw[i - 1] : null;
      const freshStart =
        !prev ||
        prev.endsSentence ||
        prev.breaksOff ||
        TRAILING_COMMA_RE.test(prev.word.text) ||
        gapBefore(i) >= 0.3;
      if (!freshStart) continue;
      // Broke off: a pause, a dash or "…", or (multi-word) a comma / full stop.
      if (/[?!؟！？]["'”’»)\]]*$/u.test(last.word.text)) continue;
      const pauseAfter = gapBefore(j);
      const brokeOff =
        last.breaksOff ||
        pauseAfter >= (len === 1 ? 0.5 : 0.3) ||
        (len === 1 ? last.endsSentence : TRAILING_COMMA_RE.test(last.word.text));
      if (!brokeOff) continue;
      // A finished multi-word sentence said twice is a full take (line pass).
      if (len >= 2 && last.endsSentence) continue;
      if (fragment.some((w, k) => k < len - 1 && (w.endsSentence || w.breaksOff))) continue;
      if (j + len > n || !fragment.every((w, k) => restartWordsMatch(w, rw[j + k]))) continue;
      // "No, no, that's wrong", "Wait. Wait." — the copy is set off again:
      // emphatic repetition, not a false start.
      const copyLast = rw[j + len - 1];
      if (
        TRAILING_COMMA_RE.test(copyLast.word.text) ||
        copyLast.endsSentence ||
        (j + len < n && gapBefore(j + len) >= 0.3) ||
        (len === 1 && activeProfile.correctionMarkers.has(last.key))
      ) {
        continue;
      }
      // The restart runs on past the fragment (at least two more words).
      let runLen = 0;
      for (let k = j; k < n && rw[k].word.speaker === speaker; k++) {
        runLen++;
        if (rw[k].endsSentence || rw[k].breaksOff) break;
      }
      if (runLen < len + 2) continue;
      out.push({ i, j, similarity: 1, remove: true, finished: false, swapped: [] });
      break;
    }
  }
  return out;
}

/**
 * Self-corrections with an explicit marker: "turn left, no, turn right",
 * "आज, नहीं, आज नहीं कल…", "gira a la izquierda, perdón, gira a la derecha".
 * The slip and the marker are removed when the correction restarts on the
 * slip's first word and replaces one or two of its words.
 */
function findMarkedSelfCorrections(rw: RestartWord[]): RestartPair[] {
  const out: RestartPair[] = [];
  const n = rw.length;
  for (let k = 1; k + 1 < n; k++) {
    if (!activeProfile.correctionMarkers.has(rw[k].key)) continue;
    // "I mean": the marker starts at "I".
    const markerStart = rw[k].key === "mean" && rw[k - 1]?.key === "i" ? k - 1 : k;
    if (markerStart < 1) continue;
    const before = rw[markerStart - 1];
    const setOff =
      TRAILING_COMMA_RE.test(before.word.text) ||
      before.breaksOff ||
      TRAILING_COMMA_RE.test(rw[k].word.text) ||
      rw[k].breaksOff ||
      rw[markerStart].word.start - before.word.end >= 0.25 ||
      rw[k + 1].word.start - rw[k].word.end >= 0.25;
    if (!setOff) continue;
    const j = k + 1;
    const speaker = rw[k].word.speaker;
    for (let i = markerStart - 1; i >= Math.max(0, markerStart - 6); i--) {
      if (rw[i].word.speaker !== speaker || rw[i].endsSentence) break;
      if (!restartWordsMatch(rw[i], rw[j])) continue;
      const slip = rw.slice(i, markerStart);
      if (slip.length < 2 || rw[j].word.speaker !== speaker) break;
      const window = rw.slice(j, Math.min(n, j + slip.length + 3));
      const swapped = slip.filter((w) => w.isContent && !wordSaidAgain(w, window));
      if (swapped.length < 1 || swapped.length > 2) break;
      const lcs = restartLcs(slip, window);
      out.push({
        i,
        j,
        similarity: lcs.length / slip.length,
        remove: true,
        finished: false,
        swapped: swapped.map((w) => w.word.text),
      });
      break;
    }
  }
  return out;
}

/** Add detector pairs that don't overlap the restart pairs already found. */
function mergeExtraPairs(pairs: RestartPair[], extra: RestartPair[]): RestartPair[] {
  let merged = [...pairs];
  for (const p of extra) {
    const overlapping = merged.filter((q) => p.i < q.j && q.i < p.j);
    // A removable restart already covers it: keep that one.
    if (overlapping.some((q) => q.remove)) continue;
    // Otherwise the dedicated detector is more specific than a weak,
    // non-removable restart match over the same words.
    if (overlapping.length > 0) merged = merged.filter((q) => !overlapping.includes(q));
    merged.push(p);
  }
  return merged.sort((a, b) => a.j - b.j || a.i - b.i);
}

/**
 * Find restarts: positions j whose first two words repeat the first two words
 * of a recent attempt at i, where the restart re-says at least half of that
 * attempt. Decide whether the attempt [i, j) can be removed.
 */
function findRestartPairs(rw: RestartWord[]): RestartPair[] {
  const pairs: RestartPair[] = [];
  const n = rw.length;
  for (let j = 2; j + 1 < n; j++) {
    for (let i = j - 2; i >= Math.max(0, j - MAX_RESTART_DISTANCE_WORDS); i--) {
      // Same first word, then the same second word — allowing the restart to
      // drop or add one word ("मैं एम कर रहा…" → "मैं कर रहा…").
      if (!restartWordsMatch(rw[i], rw[j])) continue;
      // A skipped word needs two matching words after it, so a lone common
      // word ("कर", "है") can't line up an unrelated phrase.
      // The restart may drop or add a word ("मैं एम कर…" ↔ "मैं कर…"). Not
      // from a negation, which ends a Hindi clause rather than starting one:
      // "…लड़की नहीं | मैंने कोई…" vs "…छेड़ते नहीं देखा | मैंने कोई…" is
      // not a restart at "नहीं".
      const sameOpening =
        restartWordsMatch(rw[i + 1], rw[j + 1]) ||
        (i + 3 < j &&
          j + 2 < n &&
          restartWordsMatch(rw[i + 2], rw[j + 1]) &&
          restartWordsMatch(rw[i + 3], rw[j + 2])) ||
        (!isNegation(rw[i].key) &&
          i + 2 < j &&
          j + 3 < n &&
          restartWordsMatch(rw[i + 1], rw[j + 2]) &&
          restartWordsMatch(rw[i + 2], rw[j + 3])) ||
        // Two words said in the other order ("मैं ये एक एप…" → "मैं एक यह
        // अप…"), with the take lining up again right after.
        (i + 4 < j &&
          j + 4 < n &&
          restartWordsMatch(rw[i + 1], rw[j + 2]) &&
          restartWordsMatch(rw[i + 2], rw[j + 1]) &&
          (restartWordsMatch(rw[i + 3], rw[j + 3]) || restartWordsMatch(rw[i + 4], rw[j + 4])));
      if (!sameOpening) continue;
      // A doubled first word at the restart ("…month में | मैं मैं aim…"): the
      // restart begins at the second copy, so the first goes with the attempt.
      if (
        j + 1 < n &&
        !restartWordsMatch(rw[i + 1], rw[j + 1]) &&
        restartWordsMatch(rw[i], rw[j + 1]) &&
        restartWordsMatch(rw[i + 1], rw[j + 2])
      ) {
        continue;
      }
      // Words inside an attempt already found to be abandoned line up again
      // further on ("…option दे देगा", "languages जैसे की"): that is the same
      // restart continuing, not a new one.
      // (Inside a long attempt that is *kept*, only that same alignment is
      // skipped: a real restart can still start inside it.)
      if (
        pairs.some(
          (p) =>
            i >= p.i &&
            i < p.j &&
            j > p.j &&
            (p.remove || (j - i === p.j - p.i && j < p.j + (p.j - p.i) + 4))
        ) ||
        // A match reaching back across a restart already found is a long-range
        // echo, not a new restart (it would split the final take).
        pairs.some((p) => p.remove && p.i >= i && p.j <= j)
      ) {
        break;
      }
      const attempt = rw.slice(i, j);
      // "1978 … 1970s": two numbers that share their spoken opening. A number
      // said again word for word is still a restart.
      if (
        attempt.slice(0, 3).some(isNumberWord) &&
        rw.slice(j, j + 3).some(isNumberWord) &&
        attempt.some((w, k) => rw[j + k]?.key !== w.key)
      ) {
        break;
      }
      // One speaker, and the attempt may only end a sentence on its last word:
      // a sentence end in the middle means [i, j) spans finished speech.
      const speaker = attempt[0].word.speaker;
      if (
        attempt.some((w) => w.word.speaker !== speaker) ||
        rw[j].word.speaker !== speaker ||
        attempt.slice(0, -1).some((w) => w.endsSentence)
      ) {
        break;
      }
      const restart = rw.slice(j, Math.min(n, j + attempt.length + 4));
      const lcs = restartLcs(attempt, restart);
      if (lcs.length < 2 || lcs.content < 1 || lcs.length < Math.ceil(attempt.length * 0.5)) {
        // "इसमें एक रिजिटिव में | इसमें एक इसी पीछे…": a short scrap that repeats
        // an attempt already cut, broken off again with the same opening. It
        // is the same false start once more, even when the words after it are
        // garbled differently.
        if (echoesRemovedAttempt(rw, i, j, pairs)) {
          pairs.push({
            i,
            j,
            similarity: lcs.length / attempt.length,
            remove: true,
            finished: false,
            swapped: [],
          });
        }
        // The nearest matching opening isn't a restart; farther ones won't be either.
        break;
      }

      // Removal: every content word of the attempt must be said again soon
      // after the restart. Self-corrections may swap one or two words.
      const coverage = rw.slice(j, Math.min(n, j + attempt.length + RESTART_COVERAGE_SLACK_WORDS));
      const swapped: string[] = [];
      const swappedAt: number[] = [];
      attempt.forEach((w, k) => {
        if (!w.isContent) return;
        if (wordSaidAgain(w, coverage)) return;
        // A short word ASR spelled with another vowel in the same spot of the
        // retake ("एप" → "अप" for "app").
        if (coverage.slice(Math.max(0, k - 2), k + 3).some((c) => shortVowelVariant(w, c))) return;
        swapped.push(w.word.text);
        swappedAt.push(k);
      });
      const lastWord = attempt[attempt.length - 1];
      // The attempt trails off on a word that can't end a thought ("…video के
      // लिए क्योंकि | मैं एक यह अप…") right before a full retake of its
      // opening: the few words after the last re-said one are an abandoned
      // tail and go with the attempt.
      if (
        swapped.length > 0 &&
        !lastWord.endsSentence &&
        HANGING_SUBORDINATORS.has(lastWord.key) &&
        !attempt.slice(-HANGING_TAIL_MAX_WORDS).some((w) => isClauseJoiner(w.key)) &&
        lcs.length >= HANGING_TAIL_MIN_RESAID &&
        lcs.content >= 3 &&
        swappedAt.every((k) => k >= attempt.length - HANGING_TAIL_MAX_WORDS) &&
        attempt.length - HANGING_TAIL_MAX_WORDS >= HANGING_TAIL_MIN_RESAID
      ) {
        swapped.length = 0;
      }
      // A finished sentence said twice is a full repeated take: the line pass
      // handles those (Type 1, keeper rules). An attempt ending on a joining
      // word was finished and followed by a parallel sentence. Neither is an
      // abandoned attempt.
      const similarity = lcs.length / attempt.length;
      // An attempt ending on "और" / a comma is a finished clause followed by a
      // parallel one ("…ये दिखाऊंगा और मैं आपको वो दिखाऊंगा") unless the
      // restart re-says nearly all of it ("यह वन click में वह सारे… और यह वन
      // click में उस सारे…").
      const joinedClause =
        (isClauseJoiner(lastWord.key) || TRAILING_COMMA_RE.test(lastWord.word.text)) &&
        similarity < 0.75;
      // "जाना चाहिए की नहीं जाना चाहिए", "do it or not do it": an
      // either-or ending on a negation is one finished thought, not a restart.
      const eitherOr = isNegation(lastWord.key) && attempt.length <= 6;
      const finished = lastWord.endsSentence || joinedClause || eitherOr;
      const selfCorrection =
        swapped.length === 1 &&
        attempt.length <= SELF_FIX_MAX_ATTEMPT_WORDS &&
        swapped[0] === lastWord.word.text;
      const remove = !finished && (swapped.length === 0 || selfCorrection);
      if (!remove && !finished && swapped.length > 0) {
        // "मैं aim … release कर दूँगा आप चाहते कि इसमें कोई | मैं aim … release
        // कर दूँगा completely free में": the opening of the attempt is a whole
        // retake of the restart and only its tail is new. Remove the re-said
        // opening; leave the tail for review (garbled fragments are never
        // removed automatically).
        const prefix = removableRetakePrefix(rw, attempt, j, coverage);
        if (prefix > 0) {
          pairs.push({
            i,
            j,
            similarity,
            remove: true,
            finished,
            swapped: [],
            attemptEnd: i + prefix,
          });
          // A short lead-in ("और आखिर में", "and finally") is simply kept; a
          // longer leftover fragment is offered for review.
          if (attempt.slice(prefix).filter((w) => w.isContent).length >= 2) {
            pairs.push({
              i: i + prefix,
              j,
              similarity,
              remove: false,
              finished,
              swapped,
              kind: "tail",
            });
          }
          break;
        }
      }
      if (!remove && !finished && echoesRemovedAttempt(rw, i, j, pairs)) {
        pairs.push({ i, j, similarity, remove: true, finished, swapped: [] });
        break;
      }
      pairs.push({ i, j, similarity, remove, finished, swapped });
      break;
    }
  }
  return pairs;
}

interface RestartChain {
  attempts: RestartPair[];
  keeperStart: number;
  keeperEnd: number;
}

/** Link restarts of restarts ("A… A'… A''…") into one group per line. */
function buildRestartChains(rw: RestartWord[], pairs: RestartPair[]): RestartChain[] {
  const removable = pairs.filter((p) => p.remove).sort((a, b) => a.i - b.i || a.j - b.j);
  const chains: RestartChain[] = [];
  for (const p of removable) {
    const last = chains[chains.length - 1];
    const lastJ = last ? last.attempts[last.attempts.length - 1].j : -1;
    // A restart of the previous restart (allowing a word or two such as "और"
    // between them) continues the same chain.
    if (last && p.i >= last.attempts[0].i && p.i <= lastJ + 2) {
      if (p.i < lastJ) {
        // Overlaps the previous attempt's restart: only extend forwards.
        if (p.j <= lastJ) continue;
      }
      last.attempts.push(p);
    } else {
      chains.push({ attempts: [p], keeperStart: p.j, keeperEnd: p.j });
    }
  }
  // The keeper is the final attempt: from the last restart until the next
  // chain starts, the sentence ends, or it has run as long as the attempts.
  for (let c = 0; c < chains.length; c++) {
    const chain = chains[c];
    const lastPair = chain.attempts[chain.attempts.length - 1];
    const longest = Math.max(...chain.attempts.map((a) => a.j - a.i));
    const nextStart = c + 1 < chains.length ? chains[c + 1].attempts[0].i : rw.length;
    let end = lastPair.j;
    // Only as long as the attempts (+2): the keeper protects these words, and
    // running on would shield the next fragment ("…फॉलो मी पीस आउट | अगर आप भी").
    const limit = Math.min(rw.length, nextStart, lastPair.j + longest + 2);
    while (end < limit) {
      end++;
      if (rw[end - 1].endsSentence || rw[end - 1].breaksOff) break;
    }
    chain.keeperStart = lastPair.j;
    chain.keeperEnd = Math.max(end, lastPair.j + 1);
  }
  return chains;
}

function restartTake(
  groupId: string,
  index: number,
  words: Word[],
  action: TakeRecommendedAction,
  similarity: number,
  explanation: string,
  swapped: string[]
): DuplicateTake {
  const pieces = words.map((w, k) => normalizeWordForComparison(w.text, k, w.id));
  const last = pieces[pieces.length - 1];
  const isKeeper = action === "keep";
  return {
    id: `${groupId}-t${index + 1}`,
    groupId,
    indexInGroup: index,
    wordIds: words.map((w) => w.id),
    start: words[0].start,
    end: words[words.length - 1].end,
    speaker: words[0].speaker,
    text: words.map((w) => w.text).join(" "),
    canonicalTokens: pieces.flatMap((p) => p.canonicalTokens),
    scores: {
      similarity: Number(similarity.toFixed(3)),
      completeness: isKeeper ? 0.9 : 0.4,
      redundancy: isKeeper ? 0.85 : 1,
      confidence: 0.9,
    },
    isComplete: isKeeper,
    abruptEnding: !isKeeper && !last?.hasSentenceEndPunct,
    completenessStatus: isKeeper ? "complete" : "incomplete",
    recommendedAction: action,
    uniqueTokens: swapped,
    uniqueWordIds: [],
    uniqueContentWarning: null,
    explanation,
  };
}

function restartChainToGroup(
  chain: RestartChain,
  rw: RestartWord[],
  ignoredGroupIds: Set<string>
): DuplicateTakeGroup {
  const keeperWords = rw.slice(chain.keeperStart, chain.keeperEnd).map((w) => w.word);
  const groupId = `dup-r-${rw[chain.attempts[0].i].word.id}-${keeperWords[0].id}`;
  const keeperIndex = chain.attempts.length;
  const takes: DuplicateTake[] = chain.attempts.map((a, idx) => {
    // An attempt ends where the next one (or the keeper) starts.
    const end = Math.min(
      a.attemptEnd ?? a.j,
      idx + 1 < chain.attempts.length ? chain.attempts[idx + 1].i : a.j
    );
    const attemptWords = rw.slice(a.i, Math.max(a.i + 1, end)).map((w) => w.word);
    const explanation =
      a.swapped.length > 0
        ? `Self-correction: restarted straight away and changed "${a.swapped.join(", ")}" — Take ${keeperIndex + 1} is the corrected line.`
        : `Abandoned attempt — restarted and fully re-said in Take ${keeperIndex + 1}.`;
    return restartTake(groupId, idx, attemptWords, "remove", a.similarity, explanation, a.swapped);
  });
  takes.push(
    restartTake(
      groupId,
      keeperIndex,
      keeperWords,
      "keep",
      1,
      "Final attempt after the restarts — kept.",
      []
    )
  );
  const ignored = ignoredGroupIds.has(groupId);
  // Rule C: if even the last attempt trails off, no attempt is finished —
  // nothing is removed automatically.
  const lastKeeperWord = rw[chain.keeperEnd - 1];
  const unfinished = lastKeeperWord.breaksOff || keeperWords.length < 3;
  if (unfinished) {
    for (const t of takes) {
      t.recommendedAction = "needs-review";
      t.isComplete = false;
      t.completenessStatus = "incomplete";
      t.explanation =
        "All attempts trail off before the line is finished — choose which take to keep.";
    }
  }
  const removals = takes.filter((t) => t.recommendedAction === "remove").map((t) => t.id);
  // Every attempt said the whole line again (only punctuation / casing differ):
  // a near-identical repeat (Type 1) rather than a partial restart (Type 2).
  const nearIdentical = chain.attempts.every(
    (a) => a.similarity >= 0.9 && a.j - a.i >= 0.85 * keeperWords.length
  );
  return {
    id: groupId,
    groupNumber: 0,
    matchType: nearIdentical ? "type1" : "type2",
    takes,
    overallConfidence: 0.9,
    status: ignored ? "ignored" : unfinished ? "manual-review" : "recommended",
    recommendedKeeperId: unfinished ? null : takes[keeperIndex].id,
    suggestedRemovalIds: removals,
    crossSpeaker: false,
    hasUniqueContentWarning: false,
    summary: nearIdentical
      ? `${takes.length} near-identical takes`
      : `${takes.length} related takes (restarted)`,
    explanation: unfinished
      ? "No single complete performance found — review all takes before cutting."
      : `Take ${keeperIndex + 1} is the final attempt; ${removals.length} abandoned ${removals.length === 1 ? "attempt" : "attempts"} suggested for removal.`,
  };
}

/**
 * Restart groups plus the word IDs they remove (excluded from the segment
 * pass) and the restart starts (used as extra segment boundaries).
 */
function detectRestartGroups(
  words: Word[],
  ignoredGroupIds: Set<string>
): {
  groups: DuplicateTakeGroup[];
  removedWordIds: Set<number>;
  boundaryWordIds: Set<number>;
  reviewCandidates: RestartPair[];
  restartWords: RestartWord[];
} {
  const active = words.filter((w) => !w.deleted);
  const rw = toRestartWords(active);
  const pairs = mergeExtraPairs(
    mergeExtraPairs(findRestartPairs(rw), findMarkedSelfCorrections(rw)),
    findShortFalseStarts(rw)
  );
  // Weak matches (half or less re-said) are often echoes across sentences;
  // splitting segments there cuts a final take in two.
  const boundaryWordIds = new Set<number>();
  for (const p of pairs) {
    if (!p.remove && p.similarity < 0.6) continue;
    boundaryWordIds.add(rw[p.i].word.id);
    boundaryWordIds.add(rw[p.j].word.id);
  }
  const chains = buildRestartChains(rw, pairs);
  const groups = chains.map((c) => restartChainToGroup(c, rw, ignoredGroupIds));
  // Words the line pass must not see again: removed attempts, and every take
  // of a group already sent to review (so it isn't grouped twice).
  const removedWordIds = new Set<number>();
  for (const g of groups) {
    for (const t of g.takes) {
      if (t.recommendedAction === "remove" || g.status === "manual-review") {
        for (const id of t.wordIds) removedWordIds.add(id);
      }
    }
  }
  // Restarts that re-say most of an attempt which also holds words not said
  // again ("…कर दूँगा आप चाहते कि इसमें कोई | मैं aim… कर दूँगा completely
  // free में"): not safe to cut, but worth a look.
  const reviewCandidates = pairs.filter(
    (p) =>
      (p.kind === "tail" && p.j > p.i) ||
      (!p.remove && !p.finished && p.similarity >= 0.6 && p.j - p.i <= 25)
  );
  return { groups, removedWordIds, boundaryWordIds, reviewCandidates, restartWords: rw };
}

/**
 * A restart chain can end on an attempt that itself repeats an earlier,
 * finished line ("…फॉलो मी | अगर आप भी यह | अगर आप भी यह सॉफ्टर use करना"):
 * the line pass then removes that final attempt. Fold the chain's abandoned
 * attempts into that group so the earlier line stays the one best take.
 * Returns the restart groups that were not folded in.
 */
function mergeRestartChainsIntoLineGroups(
  restartGroups: DuplicateTakeGroup[],
  lineGroups: DuplicateTakeGroup[]
): DuplicateTakeGroup[] {
  const remaining: DuplicateTakeGroup[] = [];
  for (const rg of restartGroups) {
    const keeper = rg.takes.find((t) => t.id === rg.recommendedKeeperId);
    const keeperIds = new Set(keeper?.wordIds ?? []);
    // Only when the line pass removes (nearly) the whole final attempt; a
    // partial overlap is a misaligned segment and the keeper stays protected.
    const host = lineGroups.find(
      (lg) =>
        lg.status !== "manual-review" &&
        lg.takes.some(
          (t) =>
            t.recommendedAction === "remove" &&
            keeperIds.size > 0 &&
            t.wordIds.filter((id) => keeperIds.has(id)).length >= 0.9 * keeperIds.size
        )
    );
    if (!host) {
      remaining.push(rg);
      continue;
    }
    const attempts = rg.takes
      .filter((t) => t.recommendedAction === "remove")
      .map((t, k) => ({
        ...t,
        id: `${host.id}-r${k + 1}`,
        groupId: host.id,
        explanation: `${t.explanation.split(" — ")[0]} — the line is said in full ${
          (host.takes.find((k) => k.id === host.recommendedKeeperId)?.start ?? 0) > t.start
            ? "later"
            : "earlier"
        }.`,
      }));
    const takes = [...host.takes, ...attempts]
      .sort((a, b) => a.start - b.start)
      .map((t, idx) => ({ ...t, indexInGroup: idx }));
    host.takes = takes;
    host.suggestedRemovalIds = takes
      .filter((t) => t.recommendedAction === "remove")
      .map((t) => t.id);
  }
  return remaining;
}

/**
 * Needs-review groups for near-repeats the restart pass could not safely cut,
 * when no other group already covers the attempt. The second take shown is
 * what is said next, skipping anything another group removes.
 */
function buildRestartReviewGroups(
  candidates: RestartPair[],
  rw: RestartWord[],
  existing: DuplicateTakeGroup[],
  ignoredGroupIds: Set<string>
): DuplicateTakeGroup[] {
  const grouped = new Set<number>();
  const removed = new Set<number>();
  for (const g of existing) {
    for (const t of g.takes) {
      for (const id of t.wordIds) {
        grouped.add(id);
        if (t.recommendedAction === "remove") removed.add(id);
      }
    }
  }
  const out: DuplicateTakeGroup[] = [];
  for (const p of candidates) {
    const attempt = rw.slice(p.i, p.j).map((w) => w.word);
    if (attempt.some((w) => grouped.has(w.id))) continue;
    const next: Word[] = [];
    for (let k = p.j; k < rw.length && next.length < attempt.length; k++) {
      if (!removed.has(rw[k].word.id)) next.push(rw[k].word);
    }
    if (next.length < 2) continue;
    const groupId = `dup-rv-${attempt[0].id}-${next[0].id}`;
    const reason =
      p.kind === "tail"
        ? "Left over between a removed retake and the line said again — review before removing."
        : p.swapped.length > 0
          ? `Mostly said again in the next take, but "${p.swapped.slice(0, 3).join(", ")}" isn't — review before removing.`
          : "Mostly said again in the next take — review before removing.";
    const takes = [
      restartTake(groupId, 0, attempt, "needs-review", p.similarity, reason, p.swapped),
      restartTake(groupId, 1, next, "needs-review", 1, "The take that follows.", []),
    ];
    for (const id of attempt) grouped.add(id.id);
    out.push({
      id: groupId,
      groupNumber: 0,
      matchType: "type2",
      takes,
      overallConfidence: Number(p.similarity.toFixed(3)),
      status: ignoredGroupIds.has(groupId) ? "ignored" : "manual-review",
      recommendedKeeperId: null,
      suggestedRemovalIds: [],
      crossSpeaker: false,
      hasUniqueContentWarning: p.swapped.length > 0,
      summary: `${takes.length} related takes (partial repeat)`,
      explanation: "The second take repeats most of the first — choose which to keep.",
    });
  }
  return out;
}

/**
 * The final take of a restart chain is protected from cutting. A line-pass
 * take that would cut into it can't be removed as shown, so it goes to review
 * instead of being listed as a duplicate that "Remove all" then skips.
 */
function protectRestartKeepers(
  restartGroups: DuplicateTakeGroup[],
  lineGroups: DuplicateTakeGroup[]
): void {
  const keeperIds = new Set<number>();
  for (const rg of restartGroups) {
    const keeper = rg.takes.find((t) => t.id === rg.recommendedKeeperId);
    for (const id of keeper?.wordIds ?? []) keeperIds.add(id);
  }
  if (keeperIds.size === 0) return;
  for (const lg of lineGroups) {
    let changed = false;
    for (const t of lg.takes) {
      if (t.recommendedAction === "remove" && t.wordIds.some((id) => keeperIds.has(id))) {
        t.recommendedAction = "needs-review";
        t.explanation = "Overlaps the final take of a restart — review before removing.";
        changed = true;
      }
    }
    if (changed) {
      lg.suggestedRemovalIds = lg.takes
        .filter((t) => t.recommendedAction === "remove")
        .map((t) => t.id);
    }
    if (lg.status === "ignored" || lg.takes.some((t) => t.recommendedAction === "remove")) continue;
    // Nothing to cut automatically and the final take of a restart is in this
    // group: the review card suggests keeping that take (keep-later rule),
    // not an earlier attempt.
    const finalTake = [...lg.takes]
      .reverse()
      .find((t) => t.wordIds.some((id) => keeperIds.has(id)));
    if (!finalTake || finalTake.id === lg.recommendedKeeperId) continue;
    let anyRemoved = false;
    for (const t of lg.takes) {
      if (t === finalTake) {
        t.recommendedAction = "keep";
        t.explanation = "Final take — kept.";
      } else if (t.recommendedAction === "keep") {
        // Keep-later rule: an earlier complete take whose every content word
        // is said again in the final take is a duplicate of it.
        if (
          !lg.crossSpeaker &&
          t.isComplete &&
          t.start < finalTake.start &&
          finalTake.start - t.end <= MAX_AUTO_REMOVE_GAP_S &&
          takeContentCoveredBy(t, finalTake)
        ) {
          t.recommendedAction = "remove";
          t.explanation = "Said again later in full; the final take is kept.";
          t.uniqueTokens = [];
          t.uniqueWordIds = [];
          t.uniqueContentWarning = null;
          anyRemoved = true;
        } else {
          t.recommendedAction = "needs-review";
          t.explanation =
            "Earlier take; it has words the final take doesn't — review before removing.";
        }
      }
    }
    const unresolved = lg.takes.some((t) => t.recommendedAction === "needs-review");
    lg.status = anyRemoved && !unresolved ? "recommended" : "manual-review";
    lg.recommendedKeeperId = finalTake.id;
    lg.suggestedRemovalIds = lg.takes
      .filter((t) => t.recommendedAction === "remove")
      .map((t) => t.id);
    if (anyRemoved) lg.hasUniqueContentWarning = lg.takes.some((t) => t.uniqueTokens.length > 0);
  }
}

/**
 * Two restart chains that end on the same line: the speaker finished the line
 * ("…free में release कर दूँगा"), then later restarted and finished it again
 * ("…release कर दूँगा completely free में"). Keep-later rule: the earlier
 * chain's final take is removed into the later chain's group when every
 * content word of it is said again, in much the same order, in the later
 * final take.
 */
function mergeRepeatedRestartKeepers(groups: DuplicateTakeGroup[]): DuplicateTakeGroup[] {
  const keeperOf = (g: DuplicateTakeGroup) =>
    g.takes.find((t) => t.id === g.recommendedKeeperId) ?? null;
  const merged = new Set<DuplicateTakeGroup>();
  const live = groups.filter((g) => g.status === "recommended" && !g.crossSpeaker);
  for (let a = 0; a < live.length; a++) {
    const early = live[a];
    const k1 = keeperOf(early);
    if (!k1 || !k1.isComplete) continue;
    for (let b = a + 1; b < live.length; b++) {
      const late = live[b];
      const k2 = keeperOf(late);
      if (!k2 || merged.has(late) || k2.start <= k1.end || k2.speaker !== k1.speaker) continue;
      if (k2.start - k1.end > MAX_AUTO_REMOVE_GAP_S) break;
      if (!sameLine(k1, k2)) continue;
      const moved = early.takes
        .filter((t) => t.recommendedAction === "remove" || t === k1)
        .map((t) => ({
          ...t,
          groupId: late.id,
          recommendedAction: "remove" as const,
          uniqueTokens: [],
          uniqueWordIds: [],
          uniqueContentWarning: null,
          explanation:
            t === k1
              ? "Said again later in full; the final take is kept."
              : `${t.explanation.split(" — ")[0]} — the line is said in full later.`,
        }));
      late.takes = [...moved, ...late.takes]
        .sort((x, y) => x.start - y.start)
        .map((t, idx) => ({ ...t, id: `${late.id}-t${idx + 1}`, indexInGroup: idx }));
      late.recommendedKeeperId =
        late.takes.find((t) => t.recommendedAction === "keep" && t.start === k2.start)?.id ?? null;
      late.suggestedRemovalIds = late.takes
        .filter((t) => t.recommendedAction === "remove")
        .map((t) => t.id);
      merged.add(early);
      break;
    }
  }
  return groups.filter((g) => !merged.has(g));
}

function sameLine(earlier: DuplicateTake, later: DuplicateTake): boolean {
  if (!takeContentCoveredBy(earlier, later)) return false;
  const a = takeTokens(earlier.text);
  const b = takeTokens(later.text);
  const lcs = orderedLcsLength(
    a.map((x) => x.tok),
    b.map((x) => x.tok),
    a.map((x) => x.deva),
    b.map((x) => x.deva)
  );
  const aContent = a.filter((x) => isContentToken(x.tok)).length;
  const bContent = b.filter((x) => isContentToken(x.tok)).length;
  return lcs >= 0.7 * a.length && aContent >= 0.6 * bContent;
}

/** Merging groups shifts take numbers: point removal reasons at the keeper's number. */
function renumberKeeperReferences(g: DuplicateTakeGroup): DuplicateTake[] {
  const keeperIdx = g.takes.findIndex((t) => t.id === g.recommendedKeeperId);
  if (keeperIdx < 0) return g.takes;
  return g.takes.map((t) =>
    t.recommendedAction === "remove" && /\bTake \d+\b/.test(t.explanation)
      ? { ...t, explanation: t.explanation.replace(/\bTake \d+\b/g, `Take ${keeperIdx + 1}`) }
      : t
  );
}

function takeTokens(text: string): { tok: string; deva: boolean }[] {
  const out: { tok: string; deva: boolean }[] = [];
  text
    .split(/\s+/)
    .filter(Boolean)
    .forEach((w, i) => {
      const piece = normalizeWordForComparison(w, i, i);
      const deva = isIndicPhoneticPiece(piece);
      for (const tok of piece.canonicalTokens) out.push({ tok, deva });
    });
  return out;
}

/** Every content word of `take` appears (cross-script aware) in `keeper`. */
function takeContentCoveredBy(take: DuplicateTake, keeper: DuplicateTake): boolean {
  const content = takeTokens(take.text).filter((t) => isContentToken(t.tok));
  if (content.length < 2) return false;
  const keeperToks = takeTokens(keeper.text);
  return content.every((c) =>
    keeperToks.some((k) => tokensMatchWithCrossScript(c.tok, c.deva, k.tok, k.deva))
  );
}

/**
 * Full Duplicate Take Intelligence analysis pipeline (Type 1 + Type 2, group clustering,
 * multilingual/Hinglish equivalence, completeness ranking, and unique-content safety).
 */
export function analyzeDuplicateTakes(
  words: Word[],
  options: {
    language?: TranscriptLanguage;
    ignoredGroupIds?: string[];
  } = {}
): DuplicateTakeAnalysis {
  return withLanguageProfile(options.language, () => analyzeWithActiveProfile(words, options));
}

function analyzeWithActiveProfile(
  words: Word[],
  options: {
    language?: TranscriptLanguage;
    ignoredGroupIds?: string[];
  }
): DuplicateTakeAnalysis {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const language = options.language ?? "hinglish";
  const ignoredSet = new Set(options.ignoredGroupIds ?? []);

  // Pass 1: adjacent restarts (handles long unpunctuated runs).
  const restarts = detectRestartGroups(words, ignoredSet);
  // Pass 2: takes that repeat a line elsewhere, on what pass 1 leaves.
  const remainingWords = restarts.removedWordIds.size
    ? words.map((w) =>
        restarts.removedWordIds.has(w.id) && !w.deleted ? { ...w, deleted: true } : w
      )
    : words;
  const { truncatedAtSeconds, segments } = segmentTranscriptForDuplicatesWithMeta(
    remainingWords,
    restarts.boundaryWordIds
  );
  const evidence = findPairwiseEvidence(segments);
  const clusters = buildControlledGroups(segments, evidence);

  const lineGroups = clusters
    .filter((c) => c.memberIndices.length >= 2)
    .map((c) => scoreAndRankGroup(0, c.memberIndices, c.edges, segments, ignoredSet));
  let restartGroups = mergeRestartChainsIntoLineGroups(restarts.groups, lineGroups);
  protectRestartKeepers(restartGroups, lineGroups);
  // A restart's final attempt that the keep-later rule just removed (it is
  // said again in full later) takes its abandoned attempts along with it.
  restartGroups = mergeRestartChainsIntoLineGroups(restartGroups, lineGroups);
  restartGroups = mergeRepeatedRestartKeepers(restartGroups);

  const reviewGroups = buildRestartReviewGroups(
    restarts.reviewCandidates,
    restarts.restartWords,
    [...restartGroups, ...lineGroups],
    ignoredSet
  );

  const groups: DuplicateTakeGroup[] = [...restartGroups, ...lineGroups, ...reviewGroups]
    .sort((a, b) => a.takes[0].start - b.takes[0].start)
    .map((g, idx) => ({ ...g, groupNumber: idx + 1, takes: renumberKeeperReferences(g) }));

  const takeCount = groups.reduce((s, g) => s + g.takes.length, 0);
  const suggestedRemovalCount = groups.reduce(
    (s, g) => s + (g.status === "ignored" ? 0 : g.suggestedRemovalIds.length),
    0
  );
  const elapsedMs =
    Math.round(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 100) /
    100;

  return {
    groups,
    takeCount,
    suggestedRemovalCount,
    language,
    elapsedMs,
    truncatedAtSeconds,
  };
}
