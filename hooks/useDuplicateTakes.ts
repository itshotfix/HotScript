"use client";

import { useEffect, useMemo, useState } from "react";
import {
  analyzeDuplicateTakes,
  type DuplicateTakeAnalysis,
} from "@/lib/duplicateTakes";
import type { TranscriptLanguage } from "@/lib/languages";
import type { Word } from "@/lib/types";
import type {
  DuplicateTakesWorkerRequest,
  DuplicateTakesWorkerResponse,
} from "@/workers/duplicateTakes.worker";

interface UseDuplicateTakesOptions {
  words: Word[];
  language: TranscriptLanguage;
  ignoredGroupIds: string[];
  enabled?: boolean;
}

interface DuplicateTakeHookState {
  analysis: DuplicateTakeAnalysis | null;
  analyzing: boolean;
  error: string | null;
}

// ---------------------------------------------------------------------------
// One shared analysis runner for every mounted hook.
//
// The transcript toolbar badge and the Duplicate Takes drawer both need the
// same analysis. They share one worker and one result per input key, so each
// edit is analysed once instead of once per component.
// ---------------------------------------------------------------------------

interface PendingRequest {
  args: Omit<DuplicateTakesWorkerRequest, "requestId">;
  resolve: (analysis: DuplicateTakeAnalysis) => void;
  reject: (error: Error) => void;
}

let sharedWorker: Worker | null = null;
let workerBroken = false;
let mountedHooks = 0;
let nextRequestId = 0;
const pending = new Map<number, PendingRequest>();
let lastRun: { key: string; promise: Promise<DuplicateTakeAnalysis> } | null = null;

function analyzeOnMainThread(args: PendingRequest["args"]): DuplicateTakeAnalysis {
  return analyzeDuplicateTakes(args.words, {
    language: args.language,
    ignoredGroupIds: args.ignoredGroupIds,
  });
}

function settleOnMainThread(req: PendingRequest) {
  try {
    req.resolve(analyzeOnMainThread(req.args));
  } catch (err) {
    req.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === "undefined") return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(
      new URL("../workers/duplicateTakes.worker.ts", import.meta.url),
      { type: "module" }
    );
    worker.onmessage = (ev: MessageEvent<DuplicateTakesWorkerResponse>) => {
      const msg = ev.data;
      const req = pending.get(msg.requestId);
      if (!req) return;
      pending.delete(msg.requestId);
      if (msg.type === "result") req.resolve(msg.analysis);
      else req.reject(new Error(msg.message));
    };
    worker.onerror = () => {
      // The worker failed to load: finish everything on the main thread.
      workerBroken = true;
      worker.terminate();
      sharedWorker = null;
      const waiting = Array.from(pending.values());
      pending.clear();
      for (const req of waiting) settleOnMainThread(req);
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerBroken = true;
    return null;
  }
}

function runAnalysis(key: string, args: PendingRequest["args"]): Promise<DuplicateTakeAnalysis> {
  if (lastRun && lastRun.key === key) return lastRun.promise;
  const promise = new Promise<DuplicateTakeAnalysis>((resolve, reject) => {
    const req: PendingRequest = { args, resolve, reject };
    const worker = getWorker();
    if (!worker) {
      settleOnMainThread(req);
      return;
    }
    const requestId = ++nextRequestId;
    pending.set(requestId, req);
    worker.postMessage({ requestId, ...args } satisfies DuplicateTakesWorkerRequest);
  });
  const run = { key, promise };
  lastRun = run;
  // Don't cache failures.
  promise.catch(() => {
    if (lastRun === run) lastRun = null;
  });
  return promise;
}

/** Hash of everything the analysis reads: ids, text, timing, speaker, deleted flag. */
function wordsKey(words: Word[]): string {
  let hash = 2166136261;
  const mix = (n: number) => {
    hash = Math.imul(hash ^ n, 16777619);
  };
  for (const w of words) {
    mix(w.id);
    mix(w.deleted ? 1 : 0);
    mix(w.speaker);
    mix(Math.round(w.start * 1000));
    mix(Math.round(w.end * 1000));
    for (let i = 0; i < w.text.length; i++) mix(w.text.charCodeAt(i));
  }
  return `${words.length}:${hash >>> 0}`;
}

/**
 * Runs duplicate-take analysis in a shared Web Worker, debounced, and only
 * when the transcript words, language or ignored groups change (never on
 * playhead ticks). Hooks asking for the same input share one result.
 */
export function useDuplicateTakes({
  words,
  language,
  ignoredGroupIds,
  enabled = true,
}: UseDuplicateTakesOptions): DuplicateTakeHookState {
  const key = useMemo(
    () => `${wordsKey(words)}|${language}|${ignoredGroupIds.slice().sort().join(",")}`,
    [words, language, ignoredGroupIds]
  );

  const [state, setState] = useState<DuplicateTakeHookState>({
    analysis: null,
    analyzing: false,
    error: null,
  });

  useEffect(() => {
    mountedHooks++;
    return () => {
      mountedHooks--;
      if (mountedHooks === 0) {
        sharedWorker?.terminate();
        sharedWorker = null;
        lastRun = null;
        const waiting = Array.from(pending.values());
        pending.clear();
        for (const req of waiting) req.reject(new Error("Duplicate analysis cancelled"));
      }
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (words.length === 0) {
        setState({
          analysis: {
            groups: [],
            takeCount: 0,
            suggestedRemovalCount: 0,
            language,
            elapsedMs: 0,
          },
          analyzing: false,
          error: null,
        });
        return;
      }
      setState((prev) => ({ ...prev, analyzing: true, error: null }));
      runAnalysis(key, { words, language, ignoredGroupIds }).then(
        (analysis) => {
          if (!cancelled) setState({ analysis, analyzing: false, error: null });
        },
        (err: unknown) => {
          if (cancelled) return;
          const message = err instanceof Error ? err.message : String(err);
          setState((prev) => ({ ...prev, analyzing: false, error: message }));
        }
      );
    }, 60);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `key` covers words, language and ignored groups.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  return state;
}
