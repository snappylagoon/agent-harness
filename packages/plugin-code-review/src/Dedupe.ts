import type { FindingCategory } from "./Names";

/** What dedupe reads of a stored or new finding. */
export interface Comparable {
  readonly path: string;
  readonly category: FindingCategory;
  readonly fingerprint: string;
  readonly start_line: number;
  readonly end_line: number;
}

const located = (f: Comparable): boolean => f.start_line > 0 && f.end_line >= f.start_line;

/**
 * Two findings are the same when they have the same path and either the same fingerprint, or the same category and line ranges that
 * overlap. A finding at file level (lines 0 and 0) has no range, so only its fingerprint can match. ocr has no dedupe in the
 * diff path; this is the exact one, with no similarity model.
 */
export function sameFinding(a: Comparable, b: Comparable): boolean {
  if (a.path !== b.path) return false;
  if (a.fingerprint === b.fingerprint) return true;
  if (a.category !== b.category) return false;
  return located(a) && located(b) && a.start_line <= b.end_line && b.start_line <= a.end_line;
}

/** The first of `known` that `finding` repeats, or null. */
export function duplicateOf<T extends Comparable>(finding: Comparable, known: readonly T[]): T | null {
  return known.find((k) => sameFinding(finding, k)) ?? null;
}
