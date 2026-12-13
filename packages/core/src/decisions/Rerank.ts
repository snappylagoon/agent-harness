/**
 * The rerank codec: documents with ids in, scores by id out, and the threshold bands a caller acts on.
 *
 * A reranker scores each document for a query. A caller keeps what scores high (`pickAbove`), drops what scores low
 * (`dropBelow`) and sends the band between to a slower judge (`band`); the thresholds are the caller's, calibrated per model.
 */

import type { RerankRequest, RerankResult } from "@agent-harness/openrouter";

/** A document of a rerank call: the caller's id and the text scored. */
export type RerankDocument = { readonly id: string; readonly text: string };

/** One scored document, best first in `RerankReading.ranked`. */
export type RankedDocument = { readonly id: string; readonly index: number; readonly score: number };

export type RerankReading =
  | { readonly status: "ok"; readonly ranked: readonly RankedDocument[] }
  | { readonly status: "invalid"; readonly reason: string };

/** The request for `documents` ranked against `query`; the ids stay with the caller, the result's `index` points back at them. */
export function rerankRequest(options: {
  readonly model: string;
  readonly query: string;
  readonly documents: readonly RerankDocument[];
  readonly topN?: number;
}): RerankRequest {
  return {
    model: options.model,
    query: options.query,
    documents: options.documents.map((document) => document.text),
    ...(options.topN === undefined ? {} : { top_n: options.topN }),
  };
}

/**
 * The documents of `result` by id, best score first. `invalid` when a score is not a finite number, an index points at no
 * document, or one document is scored twice; a document the provider left out (`top_n`) is simply absent.
 */
export function readRerank(documents: readonly RerankDocument[], result: RerankResult): RerankReading {
  const seen = new Set<number>();
  const ranked: RankedDocument[] = [];
  for (const entry of result.results) {
    const document = documents[entry.index];
    if (!Number.isInteger(entry.index) || document === undefined) {
      return { status: "invalid", reason: `result index ${String(entry.index)} points at no document` };
    }
    if (typeof entry.relevance_score !== "number" || !Number.isFinite(entry.relevance_score)) {
      return { status: "invalid", reason: `the score of '${document.id}' is not a number` };
    }
    if (seen.has(entry.index)) {
      return { status: "invalid", reason: `'${document.id}' is scored twice` };
    }
    seen.add(entry.index);
    ranked.push({ id: document.id, index: entry.index, score: entry.relevance_score });
  }
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return { status: "ok", ranked };
}

/** Where a score falls: `pick` at or above `high`, `drop` at or below `low`, `uncertain` between. */
export type ScoreBand = "pick" | "drop" | "uncertain";

export function band(score: number, high: number, low: number): ScoreBand {
  if (!(low <= high)) {
    throw new RangeError("the low threshold is above the high one");
  }
  if (Number.isNaN(score)) {
    return "uncertain";
  }
  return score >= high ? "pick" : score <= low ? "drop" : "uncertain";
}

/** The ranked documents at or above `high`. */
export function pickAbove(ranked: readonly RankedDocument[], high: number): RankedDocument[] {
  return ranked.filter((entry) => entry.score >= high);
}

/** The ranked documents at or below `low`. */
export function dropBelow(ranked: readonly RankedDocument[], low: number): RankedDocument[] {
  return ranked.filter((entry) => entry.score <= low);
}
