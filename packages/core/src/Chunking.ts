/**
 * Splits a text into chunks that fit an embedding model's input window.
 *
 * Pure and deterministic: the same text and options give the same chunks. The window comes from the model's
 * capabilities (`input.maxTokens`), cut by a safety margin because `AiTokenCounter` counts roughly. Nothing is dropped:
 * every character of the text lands in at least one chunk. Chunks are contiguous runs of the text, so each one is
 * `text.slice(start, end)`; neighbours overlap by up to `overlapTokens`, so a sentence cut at a boundary is whole in one
 * of them.
 *
 * Cuts fall on the coarsest boundary that fits: paragraph, then line, then sentence, then word. A single unbreakable run
 * longer than the window (a base64 blob, a minified line) is cut hard, by code points, and reported (`hard`).
 */

import type { AiTokenCounter } from "./Tokens";
import { denseTokenCounter } from "./ChunkTokens";
import { AiRole, aiMessageFromText } from "./Messages";

/** The share of the window left unused by default: counts are rough, and a model that rejects an over-long input is worse than a smaller chunk. */
export const DEFAULT_SAFETY_MARGIN = 0.2;
/** The most overlap by default, in tokens; a tenth of the budget when that is less. */
export const DEFAULT_OVERLAP_TOKENS = 64;

export type ChunkOptions = {
  /** The model's input window in tokens (`capabilities.input.maxTokens`). */
  readonly windowTokens: number;
  /** The share of the window kept free, 0 up to but excluding 1. Default `DEFAULT_SAFETY_MARGIN`. */
  readonly safetyMargin?: number;
  /** Tokens repeated at the start of the next chunk, at most. Default 64, or a tenth of the budget when that is less. */
  readonly overlapTokens?: number;
  /** Default `denseTokenCounter` (`ChunkTokens.ts`): the rough count, dearer for identifiers, blobs and punctuation-heavy text. */
  readonly counter?: AiTokenCounter;
  /** The most characters (UTF-16 units) a chunk may have, when the model limits them (`limits.text.maxChars`). Default: no cap. */
  readonly maxChars?: number;
};

/** One chunk: `text` is `source.slice(start, end)`. */
export type TextChunk = {
  readonly index: number;
  readonly text: string;
  /** UTF-16 offsets into the source text. */
  readonly start: number;
  readonly end: number;
  /** Whether the chunk holds a run that had no boundary to cut at and was split by code points. */
  readonly hard: boolean;
};

export type Chunked = {
  readonly chunks: readonly TextChunk[];
  /** The tokens each chunk may hold: the window less the safety margin. */
  readonly budgetTokens: number;
  /** How many hard (boundary-less) cuts were made. */
  readonly hardSplits: number;
};

/** The tokens a chunk may hold for a window and margin. At least 1. */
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

/** `text` cut before each of `indices` (each inside it): the pieces concatenate back to the text. */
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

/**
 * Where a run of white space (each maximal run followed by a character that is not white space) is a place to cut, by `cuts`
 * (given the run, and where it starts). One pass: the patterns this replaces looked back from every position over the run
 * before it, and a long run of spaces took quadratic time.
 */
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

// Lossless splitters: each returns pieces whose concatenation is the input, the separator kept on the piece before it.
// Written as scans, not look-behind patterns: those backtrack over a whole run of white space from each position inside it.
const SPLITTERS: readonly ((text: string) => string[])[] = [
  // after a blank line (and any white space that follows it)
  (text) => cutAt(text, cutsAfterRuns(text, (run) => BLANK_LINE.test(run))),
  (text) => text.split(/(?<=\n)(?=[^\n])/),
  // after a sentence's end: . ! ? and the quotes and brackets that close it, then white space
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

/** Chunks `text` for a model window. An empty text is no chunks; any other text is at least one. */
export function chunkText(text: string, options: ChunkOptions): Chunked {
  const budget = chunkBudget(options.windowTokens, options.safetyMargin);
  const counter = options.counter ?? denseTokenCounter;
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY;
  if (!(maxChars >= 1)) {
    throw new RangeError(`maxChars must be at least 1, got ${options.maxChars}`);
  }
  const overlapBudget = Math.min(options.overlapTokens ?? Math.min(DEFAULT_OVERLAP_TOKENS, Math.floor(budget / 10)), Math.floor(budget / 2));
  if (text.length === 0) {
    return { chunks: [], budgetTokens: budget, hardSplits: 0 };
  }

  const base = counter([aiMessageFromText(AiRole.USER, "")]);
  // The tokens of a text itself, without the per-message framing the counter adds.
  const cost = (value: string): number => counter([aiMessageFromText(AiRole.USER, value)]) - base;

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
    // No boundary at all: cut by code points to the longest run that fits.
    const points = Array.from(piece);
    let at = offset;
    let from = 0;
    while (from < points.length) {
      // the longest run that fits: doubled until one does not, then halved between the last that did and that one (a cost per
      // probe in the size of the run, so a blob of megabytes is cut in linear time)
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
  // characters of atoms [a, b): the chunk's length, when the model caps it
  const lengths = [0];
  for (const atom of atoms) {
    lengths.push((lengths[lengths.length - 1] as number) + atom.text.length);
  }
  const chars = (a: number, b: number): number => (lengths[b] as number) - (lengths[a] as number);
  const chunks: TextChunk[] = [];
  let prevFrom = 0;
  let prevEnd = 0;
  while (prevEnd < atoms.length) {
    // The overlap: whole atoms from the end of the previous chunk, within the overlap budget, never all of it.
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
    // The estimate is a sum of parts; the counter may disagree about the whole.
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
