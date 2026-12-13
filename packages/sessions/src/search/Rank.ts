/**
 * Ranking, shared by every search: the cosine, Reciprocal Rank Fusion of two channels (a word one and a semantic one),
 * the absolute relevance a hit carries, and the bound on how much one search reads.
 *
 * The order is the fusion's; the relevance is not rank at all but the larger of two absolute measures: the share of the
 * query's distinctive terms the text holds, and the cosine. So a hit that bears on nothing asked is below any floor, however
 * few rows there are to rank.
 */

import { lexicalCoverage } from "./Terms";

/** The canonical Reciprocal Rank Fusion constant, as Context Lake's search. */
export const RRF_K = 60;
/** Each channel ranks at least this many before fusion (more when `limit` asks for more). */
export const CANDIDATES_PER_CHANNEL = 30;
/** The most rows one search reads to rank: the newest of what it reaches. A search reads rows, it does not index them. */
export const SCAN_BOUND = 5000;

/** The cosine of two vectors, in code; 0 for a zero vector, for vectors of different sizes, and for one with a value that is not a finite number: never NaN. */
export function cosine(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    return 0;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const size = Math.min(left.length, right.length);
  for (let index = 0; index < size; index += 1) {
    dot += (left[index] as number) * (right[index] as number);
  }
  for (const value of left) {
    leftNorm += value * value;
  }
  for (const value of right) {
    rightNorm += value * value;
  }
  const norms = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  const value = norms === 0 ? 0 : dot / norms;
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

/** One channel's share of a fused score, for a 1-based rank. */
export function rrf(rank: number): number {
  return 1.0 / (RRF_K + rank);
}

/**
 * Reciprocal Rank Fusion of ranked channels: an item's score is the sum, over the channels it is in, of `rrf(rank)`, ranks
 * from 1. Best first; equal scores keep the order of the first channel they appear in (the lexical one's).
 */
export function fuse<T>(channels: readonly (readonly T[])[]): { readonly item: T; readonly score: number }[] {
  const scores = new Map<T, number>();
  for (const channel of channels) {
    channel.forEach((item, index) => scores.set(item, (scores.get(item) ?? 0) + rrf(index + 1)));
  }
  return [...scores].map(([item, score]) => ({ item, score })).sort((a, b) => b.score - a.score);
}

/**
 * `score` against the best achievable: rank 1 in every channel that ran. Rank-based, so it says where a hit stands among the
 * others and never how well it matches: a gate reads `relevanceOf`, not this.
 */
export function relevance(score: number, channels: number): number {
  return channels > 0 ? Math.min(1.0, score / (channels * rrf(1))) : 0.0;
}

/**
 * How relevant a hit is, 0..1, absolute: the larger of the lexical coverage and the cosine (a negative cosine is 0). A hit
 * is in one channel or both; the measure of a channel it is not in is 0.
 */
export function relevanceOf(coverage: number, similarity: number | null): number {
  return Math.min(1, Math.max(coverage, similarity === null ? 0 : Math.max(0, similarity)));
}

/** What `rankChannels` is given: the candidates, newest first, and how to measure each. */
export type RankInput<T> = {
  /** Newest first: among equals the newest wins. */
  readonly items: readonly T[];
  readonly textOf: (item: T) => string;
  /** The cosine against the query's vector, or null when the item has none of the query's model and size. */
  readonly similarityOf: (item: T) => number | null;
  /** The query's distinctive terms (`queryTerms`). */
  readonly terms: readonly string[];
  readonly limit: number;
  /** Which channels run. */
  readonly words: boolean;
  readonly semantic: boolean;
};

export type Ranked<T> = {
  readonly item: T;
  /** RRF. */
  readonly score: number;
  /** Absolute, `relevanceOf`. */
  readonly relevance: number;
  readonly similarity: number | null;
  readonly coverage: number;
};

/**
 * Two channels over the candidates, fused: the word one (the items that hold a distinctive term, most terms first, the newest
 * among equals) and the semantic one (the items with a cosine, the nearest first). Best first, at most `limit`.
 */
export function rankChannels<T>(input: RankInput<T>): Ranked<T>[] {
  const perChannel = Math.max(CANDIDATES_PER_CHANNEL, 2 * input.limit);
  const coverage = new Map<T, number>();
  const similarity = new Map<T, number | null>();
  for (const item of input.items) {
    coverage.set(item, input.words ? lexicalCoverage(input.terms, input.textOf(item)) : 0);
    similarity.set(item, input.semantic ? input.similarityOf(item) : null);
  }
  const lexical = input.items
    .filter((item) => (coverage.get(item) as number) > 0)
    .sort((a, b) => (coverage.get(b) as number) - (coverage.get(a) as number))
    .slice(0, perChannel);
  const near = input.items
    .filter((item) => similarity.get(item) !== null)
    .sort((a, b) => (similarity.get(b) as number) - (similarity.get(a) as number))
    .slice(0, perChannel);
  return fuse([lexical, near])
    .slice(0, input.limit)
    .map(({ item, score }) => ({
      item,
      score,
      relevance: relevanceOf(coverage.get(item) as number, similarity.get(item) ?? null),
      similarity: similarity.get(item) ?? null,
      coverage: coverage.get(item) as number,
    }));
}
