
import { lexicalCoverage } from "./Terms";

export const RRF_K = 60;
export const CANDIDATES_PER_CHANNEL = 30;
export const SCAN_BOUND = 5000;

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

export function rrf(rank: number): number {
  return 1.0 / (RRF_K + rank);
}

export function fuse<T>(channels: readonly (readonly T[])[]): { readonly item: T; readonly score: number }[] {
  const scores = new Map<T, number>();
  for (const channel of channels) {
    channel.forEach((item, index) => scores.set(item, (scores.get(item) ?? 0) + rrf(index + 1)));
  }
  return [...scores].map(([item, score]) => ({ item, score })).sort((a, b) => b.score - a.score);
}

export function relevance(score: number, channels: number): number {
  return channels > 0 ? Math.min(1.0, score / (channels * rrf(1))) : 0.0;
}

export function relevanceOf(coverage: number, similarity: number | null): number {
  return Math.min(1, Math.max(coverage, similarity === null ? 0 : Math.max(0, similarity)));
}

export type RankInput<T> = {
  readonly items: readonly T[];
  readonly textOf: (item: T) => string;
  readonly similarityOf: (item: T) => number | null;
  readonly terms: readonly string[];
  readonly limit: number;
  readonly words: boolean;
  readonly semantic: boolean;
};

export type Ranked<T> = {
  readonly item: T;
  readonly score: number;
  readonly relevance: number;
  readonly similarity: number | null;
  readonly coverage: number;
};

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
