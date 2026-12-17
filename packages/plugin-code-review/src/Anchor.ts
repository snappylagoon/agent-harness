/**
 * Line anchoring (ocr `internal/diff/resolver.go`). The model quotes `existing_code`; this finds the lines it came from.
 * Order: the new side of the diff (context and added lines), then the old side (context and deleted lines), then the whole new
 * file. Lines are trimmed, a leading `+` or `-` of a diff line is dropped and blank lines are ignored, so the match is one
 * consecutive run of non-blank lines. No match gives null: the finding is then filed at file level (lines 0 and 0).
 */

export const HunkLineType = { Context: "context", Added: "added", Deleted: "deleted" } as const;
export type HunkLineType = (typeof HunkLineType)[keyof typeof HunkLineType];

export interface HunkLine {
  readonly type: HunkLineType;
  readonly text: string;
  /** 1-based line in the old file; 0 for an added line. */
  readonly oldLine: number;
  /** 1-based line in the new file; 0 for a deleted line. */
  readonly newLine: number;
}

export const AnchorSide = { New: "new", Old: "old", File: "file" } as const;
export type AnchorSide = (typeof AnchorSide)[keyof typeof AnchorSide];

export interface Anchor {
  readonly start: number;
  readonly end: number;
  readonly side: AnchorSide;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The lines of a unified diff of one file, with their numbers on both sides. Lines before the first hunk header are ignored. */
export function parseHunks(diff: string): HunkLine[] {
  const lines: HunkLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of diff.replaceAll("\r\n", "\n").split("\n")) {
    const header = HUNK_HEADER.exec(raw);
    if (header !== null) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    const mark = raw[0];
    if (mark === "+") lines.push({ type: HunkLineType.Added, text: raw.slice(1), oldLine: 0, newLine: newLine++ });
    else if (mark === "-") lines.push({ type: HunkLineType.Deleted, text: raw.slice(1), oldLine: oldLine++, newLine: 0 });
    else if (mark === " " || raw === "") {
      // a blank context line may arrive with its space trimmed; the last empty string of a split is not a line
      lines.push({ type: HunkLineType.Context, text: raw.slice(1), oldLine: oldLine++, newLine: newLine++ });
    }
  }
  return lines;
}

/** The lines of a quoted snippet that carry text: trimmed, blanks removed. `unmarked` also drops one leading `+` or `-`, for a snippet copied from a diff. */
export function snippetLines(code: string, unmarked = false): string[] {
  const out: string[] = [];
  for (const raw of code.replaceAll("\r\n", "\n").split("\n")) {
    const text = (unmarked ? raw.replace(/^[+-]/, "") : raw).trim();
    if (text !== "") out.push(text);
  }
  return out;
}

interface Numbered {
  readonly text: string;
  readonly line: number;
}

function findRun(needle: readonly string[], hay: readonly Numbered[]): { start: number; end: number } | null {
  if (needle.length === 0 || needle.length > hay.length) return null;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j]!.text !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return { start: hay[i]!.line, end: hay[i + needle.length - 1]!.line };
  }
  return null;
}

const side = (lines: readonly HunkLine[], keep: HunkLineType, number: (l: HunkLine) => number): Numbered[] =>
  lines
    .filter((l) => (l.type === HunkLineType.Context || l.type === keep) && l.text.trim() !== "")
    .map((l) => ({ text: l.text.trim(), line: number(l) }));

/** Where `existingCode` is, or null. `fileContent` is the whole new file, when the caller has it. The snippet is tried as written, then without diff marks. */
export function resolveLines(existingCode: string, diff: string, fileContent?: string): Anchor | null {
  const hunks = parseHunks(diff);
  const newSide = side(hunks, HunkLineType.Added, (l) => l.newLine);
  const oldSide = side(hunks, HunkLineType.Deleted, (l) => l.oldLine);
  const whole: Numbered[] =
    fileContent === undefined
      ? []
      : fileContent
          .replaceAll("\r\n", "\n")
          .split("\n")
          .map((text, i) => ({ text: text.trim(), line: i + 1 }))
          .filter((l) => l.text !== "");
  for (const needle of [snippetLines(existingCode), snippetLines(existingCode, true)]) {
    if (needle.length === 0) continue;
    const onNew = findRun(needle, newSide);
    if (onNew !== null) return { ...onNew, side: AnchorSide.New };
    const onOld = findRun(needle, oldSide);
    if (onOld !== null) return { ...onOld, side: AnchorSide.Old };
    const inFile = findRun(needle, whole);
    if (inFile !== null) return { ...inFile, side: AnchorSide.File };
  }
  return null;
}
