
import type { RerankRequest, RerankResult } from "@agent-harness/openrouter";

export type RerankDocument = { readonly id: string; readonly text: string };

export type RankedDocument = { readonly id: string; readonly index: number; readonly score: number };

export type RerankReading =
  | { readonly status: "ok"; readonly ranked: readonly RankedDocument[] }
  | { readonly status: "invalid"; readonly reason: string };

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

export function pickAbove(ranked: readonly RankedDocument[], high: number): RankedDocument[] {
  return ranked.filter((entry) => entry.score >= high);
}

export function dropBelow(ranked: readonly RankedDocument[], low: number): RankedDocument[] {
  return ranked.filter((entry) => entry.score <= low);
}
