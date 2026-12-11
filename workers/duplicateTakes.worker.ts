import {
  analyzeDuplicateTakes,
  type DuplicateTakeAnalysis,
} from "@/lib/duplicateTakes";
import type { TranscriptLanguage } from "@/lib/languages";
import type { Word } from "@/lib/types";

export interface DuplicateTakesWorkerRequest {
  requestId: number;
  words: Word[];
  language: TranscriptLanguage;
  ignoredGroupIds: string[];
}

export type DuplicateTakesWorkerResponse =
  | {
      type: "result";
      requestId: number;
      analysis: DuplicateTakeAnalysis;
    }
  | {
      type: "error";
      requestId: number;
      message: string;
    };

self.onmessage = (event: MessageEvent<DuplicateTakesWorkerRequest>) => {
  const { requestId, words, language, ignoredGroupIds } = event.data;
  try {
    const analysis = analyzeDuplicateTakes(words, {
      language,
      ignoredGroupIds,
    });
    const response: DuplicateTakesWorkerResponse = {
      type: "result",
      requestId,
      analysis,
    };
    self.postMessage(response);
  } catch (err) {
    const response: DuplicateTakesWorkerResponse = {
      type: "error",
      requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
