import type { FindingCategory } from "./Names";

export interface Comparable {
  readonly path: string;
  readonly category: FindingCategory;
  readonly fingerprint: string;
  readonly start_line: number;
  readonly end_line: number;
}

const located = (f: Comparable): boolean => f.start_line > 0 && f.end_line >= f.start_line;

export function sameFinding(a: Comparable, b: Comparable): boolean {
  if (a.path !== b.path) return false;
  if (a.fingerprint === b.fingerprint) return true;
  if (a.category !== b.category) return false;
  return located(a) && located(b) && a.start_line <= b.end_line && b.start_line <= a.end_line;
}

export function duplicateOf<T extends Comparable>(finding: Comparable, known: readonly T[]): T | null {
  return known.find((k) => sameFinding(finding, k)) ?? null;
}
