
export type DiffLine = { readonly kind: "same" | "removed" | "added"; readonly text: string };

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i]![j] = a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) {
      out.push({ kind: "removed", text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: "added", text: b[j]! });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) {
    out.push({ kind: "removed", text: a[i]! });
  }
  for (; j < b.length; j += 1) {
    out.push({ kind: "added", text: b[j]! });
  }
  return out;
}

export type DiffOp = "add" | "remove" | "replace";
export type DiffChange = { readonly path: string; readonly op: DiffOp; readonly before?: unknown; readonly after?: unknown };
export type DiffHunk = { readonly old_start: number; readonly old_lines: number; readonly new_start: number; readonly new_lines: number; readonly lines: readonly string[] };
export type TextDiff = { readonly path: string; readonly hunks: readonly DiffHunk[] };
export type DocumentDiff = { readonly identical: boolean; readonly changes: readonly DiffChange[]; readonly text: readonly TextDiff[] };
export type DiffDocumentsOptions = { readonly textCap?: number };

export const DIFF_TEXT_CAP = 256 * 1024;
const TEXT_LEAF_MIN = 80;
const CONTEXT = 3;
const BLOB_REF = /^blob:[0-9a-f]+$/i;
const MARK = { same: " ", removed: "-", added: "+" } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const pointer = (parent: string, key: string | number): string => `${parent}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;

function equal(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => equal(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && equal(a[key], b[key]));
  }
  return false;
}

function hunksOf(before: string, after: string): DiffHunk[] {
  const lines = lineDiff(before, after);
  const changed: number[] = [];
  lines.forEach((line, index) => {
    if (line.kind !== "same") {
      changed.push(index);
    }
  });
  const hunks: DiffHunk[] = [];
  let at = 0;
  while (at < changed.length) {
    let first = changed[at]!;
    let last = first;
    at += 1;
    while (at < changed.length && changed[at]! - last <= 2 * CONTEXT + 1) {
      last = changed[at]!;
      at += 1;
    }
    first = Math.max(0, first - CONTEXT);
    last = Math.min(lines.length - 1, last + CONTEXT);
    let oldNo = 1;
    let newNo = 1;
    for (let i = 0; i < first; i += 1) {
      oldNo += lines[i]!.kind === "added" ? 0 : 1;
      newNo += lines[i]!.kind === "removed" ? 0 : 1;
    }
    const slice = lines.slice(first, last + 1);
    const oldLines = slice.filter((line) => line.kind !== "added").length;
    const newLines = slice.filter((line) => line.kind !== "removed").length;
    hunks.push({
      old_start: oldLines === 0 ? oldNo - 1 : oldNo,
      old_lines: oldLines,
      new_start: newLines === 0 ? newNo - 1 : newNo,
      new_lines: newLines,
      lines: slice.map((line) => `${MARK[line.kind]}${line.text}`),
    });
  }
  return hunks;
}

export function diffDocuments(from: unknown, to: unknown, options: DiffDocumentsOptions = {}): DocumentDiff {
  const cap = options.textCap ?? DIFF_TEXT_CAP;
  const changes: DiffChange[] = [];
  const text: TextDiff[] = [];
  const walk = (path: string, a: unknown, b: unknown): void => {
    if (equal(a, b)) {
      return;
    }
    if (isRecord(a) && isRecord(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const here = pointer(path, key);
        if (!(key in b)) {
          changes.push({ path: here, op: "remove", before: a[key] });
        } else if (!(key in a)) {
          changes.push({ path: here, op: "add", after: b[key] });
        } else {
          walk(here, a[key], b[key]);
        }
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
        const here = pointer(path, i);
        if (i >= b.length) {
          changes.push({ path: here, op: "remove", before: a[i] });
        } else if (i >= a.length) {
          changes.push({ path: here, op: "add", after: b[i] });
        } else {
          walk(here, a[i], b[i]);
        }
      }
      return;
    }
    changes.push({ path, op: "replace", before: a, after: b });
    if (typeof a === "string" && typeof b === "string" && a.length <= cap && b.length <= cap && !BLOB_REF.test(a) && !BLOB_REF.test(b)
      && (a.includes("\n") || b.includes("\n") || a.length > TEXT_LEAF_MIN || b.length > TEXT_LEAF_MIN)) {
      text.push({ path, hunks: hunksOf(a, b) });
    }
  };
  walk("", from, to);
  return { identical: changes.length === 0, changes, text };
}
