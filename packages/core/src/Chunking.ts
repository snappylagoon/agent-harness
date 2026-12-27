
import type { AiTokenCounter } from "./Tokens";
import { promptTokens } from "./TextTokens";
import { AiRole, aiMessageFromText } from "./Messages";

export const DEFAULT_SAFETY_MARGIN = 0.2;
export const DEFAULT_OVERLAP_TOKENS = 64;

export type ChunkOptions = {
  readonly windowTokens: number;
  readonly safetyMargin?: number;
  readonly overlapTokens?: number;
  readonly counter?: AiTokenCounter;
  readonly maxChars?: number;
};

export type TextChunk = {
  readonly index: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly hard: boolean;
};

export type Chunked = {
  readonly chunks: readonly TextChunk[];
  readonly budgetTokens: number;
  readonly hardSplits: number;
};

export function chunkBudget(windowTokens: number, safetyMargin: number = DEFAULT_SAFETY_MARGIN): number {
  if (!Number.isFinite(windowTokens) || windowTokens < 1) {
    throw new RangeError(`windowTokens must be at least 1, got ${windowTokens}`);
  }
  if (!(safetyMargin >= 0 && safetyMargin < 1)) {
    throw new RangeError(`safetyMargin must be in [0, 1), got ${safetyMargin}`);
  }
  return Math.max(1, Math.floor(windowTokens * (1 - safetyMargin)));
}

type Atom = { readonly text: string; readonly start: number; readonly hard: boolean };

function cutAt(text: string, indices: readonly number[]): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const at of indices) {
    pieces.push(text.slice(from, at));
    from = at;
  }
  pieces.push(text.slice(from));
  return pieces;
}

const BLANK_LINE = /\n[ \t]*\n/;
const TERMINATOR = /[.!?。！？…]/;
const CLOSER = /["')\]]/;

function cutsAfterRuns(text: string, cuts: (run: string, start: number) => boolean): number[] {
  const indices: number[] = [];
  for (const run of text.matchAll(/\s+/g)) {
    const end = run.index + run[0].length;
    if (end < text.length && cuts(run[0], run.index)) {
      indices.push(end);
    }
  }
  return indices;
}

const SPLITTERS: readonly ((text: string) => string[])[] = [
  (text) => cutAt(text, cutsAfterRuns(text, (run) => BLANK_LINE.test(run))),
  (text) => text.split(/(?<=\n)(?=[^\n])/),
  (text) =>
    cutAt(
      text,
      cutsAfterRuns(text, (_run, start) => {
        let at = start - 1;
        while (at >= 0 && CLOSER.test(text[at] as string)) {
          at -= 1;
        }
        return at >= 0 && TERMINATOR.test(text[at] as string);
      }),
    ),
  (text) => text.split(/(?<=\s)(?=\S)/),
];

export function chunkText(text: string, options: ChunkOptions): Chunked {
  const budget = chunkBudget(options.windowTokens, options.safetyMargin);
  const counter = options.counter;
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY;
  if (!(maxChars >= 1)) {
    throw new RangeError(`maxChars must be at least 1, got ${options.maxChars}`);
  }
  const overlapBudget = Math.min(options.overlapTokens ?? Math.min(DEFAULT_OVERLAP_TOKENS, Math.floor(budget / 10)), Math.floor(budget / 2));
  if (text.length === 0) {
    return { chunks: [], budgetTokens: budget, hardSplits: 0 };
  }

  const base = counter?.([aiMessageFromText(AiRole.USER, "")]) ?? 0;
  const cost = counter ? (value: string): number => counter([aiMessageFromText(AiRole.USER, value)]) - base : promptTokens;

  let hardSplits = 0;
  const atoms: Atom[] = [];
  const atomize = (piece: string, offset: number, level: number): void => {
    if (piece.length === 0) {
      return;
    }
    if (piece.length <= maxChars && cost(piece) <= budget) {
      atoms.push({ text: piece, start: offset, hard: false });
      return;
    }
    for (let l = level; l < SPLITTERS.length; l++) {
      const parts = (SPLITTERS[l] as (text: string) => string[])(piece);
      if (parts.length > 1) {
        let at = offset;
        for (const part of parts) {
          atomize(part, at, l + 1);
          at += part.length;
        }
        return;
      }
    }
    const points = Array.from(piece);
    let at = offset;
    let from = 0;
    while (from < points.length) {
      const remaining = points.length - from;
      const fits = (size: number): boolean => {
        const run = points.slice(from, from + size).join("");
        return run.length <= maxChars && cost(run) <= budget;
      };
      let lo = 1;
      let hi = remaining + 1;
      for (let probe = 2; probe <= remaining; probe *= 2) {
        if (fits(probe)) {
          lo = probe;
        } else {
          hi = probe;
          break;
        }
      }
      if (hi === remaining + 1 && lo < remaining && !fits(remaining)) {
        hi = remaining;
      } else if (hi === remaining + 1 && lo < remaining) {
        lo = remaining;
      }
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (fits(mid)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const slice = points.slice(from, from + lo).join("");
      atoms.push({ text: slice, start: at, hard: true });
      hardSplits += 1;
      at += slice.length;
      from += lo;
    }
  };
  atomize(text, 0, 0);

  const costs = atoms.map((atom) => cost(atom.text));
  const lengths = [0];
  for (const atom of atoms) {
    lengths.push((lengths[lengths.length - 1] as number) + atom.text.length);
  }
  const chars = (a: number, b: number): number => (lengths[b] as number) - (lengths[a] as number);
  const chunks: TextChunk[] = [];
  let prevFrom = 0;
  let prevEnd = 0;
  while (prevEnd < atoms.length) {
    let from = prevEnd;
    let sum = 0;
    while (from > prevFrom + 1 && chunks.length > 0 && sum + (costs[from - 1] as number) <= overlapBudget) {
      from -= 1;
      sum += costs[from] as number;
    }
    while (from < prevEnd && (sum + (costs[prevEnd] as number) > budget || chars(from, prevEnd + 1) > maxChars)) {
      sum -= costs[from] as number;
      from += 1;
    }
    let end = prevEnd;
    while (end < atoms.length && (end === prevEnd || (sum + (costs[end] as number) <= budget && chars(from, end + 1) <= maxChars))) {
      sum += costs[end] as number;
      end += 1;
    }
    const textOf = (a: number, b: number): string => atoms.slice(a, b).map((atom) => atom.text).join("");
    while (end - prevEnd > 1 && (cost(textOf(from, end)) > budget || chars(from, end) > maxChars)) {
      end -= 1;
    }
    const first = atoms[from] as Atom;
    chunks.push({
      index: chunks.length,
      text: textOf(from, end),
      start: first.start,
      end: first.start + textOf(from, end).length,
      hard: atoms.slice(from, end).some((atom) => atom.hard),
    });
    prevFrom = from;
    prevEnd = end;
  }
  return { chunks, budgetTokens: budget, hardSplits };
}
