// Pure: decides where the final dictated text goes when a recording stops (plan default 5).
// Indexes are UTF-16 units (like a textarea); character class checks are code-point aware.

/** One edit made to the draft while recording: `deleted` and `inserted` are lengths in UTF-16 units. */
export interface DraftEdit {
  start: number;
  deleted: number;
  inserted: number;
}

export const CommitKind = { Insert: "insert", Clipboard: "clipboard", Noop: "noop" } as const;
export type CommitKind = (typeof CommitKind)[keyof typeof CommitKind];

export type TranscriptCommit =
  | { kind: typeof CommitKind.Insert; draft: string; caret: number }
  | { kind: typeof CommitKind.Clipboard; text: string }
  | { kind: typeof CommitKind.Noop };

export interface TranscriptCommitInput {
  /** The draft now. */
  draft: string;
  /** The caret captured when recording started (in the draft of that time). */
  caret: number;
  edits: readonly DraftEdit[];
  text: string;
  sessionChanged: boolean;
}

/** Maps the start caret through the edits in order: before shifts, at or after stays, spanning clamps to the edit start. */
export function mapCaret(caret: number, edits: readonly DraftEdit[]): number {
  let mapped = caret;
  for (const edit of edits) {
    const end = edit.start + edit.deleted;
    if (edit.start >= mapped) continue;
    mapped = end <= mapped ? mapped + edit.inserted - edit.deleted : edit.start;
  }
  return mapped;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\u3000-\u303f\uff00-\uffef]/u;
const OPENING = /^[([{"'\u201c\u2018\u00ab\u00bf\u00a1\u201e]$/u;
const CLOSING = /^[)\]}"',.;:!?\u2026\u201d\u2019\u00bb]$/u;

const firstChar = (s: string): string => Array.from(s.slice(0, 2))[0] ?? "";
const lastChar = (s: string): string => {
  const chars = Array.from(s.slice(-2));
  const last = chars[chars.length - 1] ?? "";
  return last;
};

export function needsSpaceBefore(left: string, text: string): boolean {
  if (left === "" || /\s/u.test(left) || OPENING.test(left) || CJK.test(left)) return false;
  const first = firstChar(text);
  return !(CJK.test(first) || CLOSING.test(first));
}

export function needsSpaceAfter(right: string, text: string): boolean {
  if (right === "" || /\s/u.test(right) || CLOSING.test(right) || CJK.test(right)) return false;
  const last = lastChar(text);
  return !(CJK.test(last) || OPENING.test(last));
}

/** A range of the draft in UTF-16 units: the text a live dictation inserted so far. */
export interface Span {
  start: number;
  end: number;
}

export interface PhraseInsert {
  draft: string;
  /** Just after the inserted text and the space after it, if one was added. */
  caret: number;
  /** The range of the inserted text and the space before it; the space after it is left out, so the next phrase inserts at `end`. */
  start: number;
  end: number;
}

/** One phrase goes into the draft at `at` with the space rules of a commit (text is trimmed; the caller skips an empty one). */
export function insertPhraseAt(draft: string, at: number, text: string): PhraseInsert {
  const t = text.trim();
  const index = Math.min(Math.max(at, 0), draft.length);
  const before = draft.slice(0, index);
  const after = draft.slice(index);
  const lead = needsSpaceBefore(lastChar(before), t) ? " " : "";
  const trail = needsSpaceAfter(firstChar(after), t) ? " " : "";
  const end = index + lead.length + t.length;
  return { draft: before + lead + t + trail + after, caret: end + trail.length, start: index, end };
}

/** The span after one edit of the draft. Before the span: it shifts. At or after its end: it stays. Touching it: the text is the person's now, the span grows or shrinks with the edit and the next phrase still goes after its end. */
export function mapSpan(span: Span, edit: DraftEdit): Span {
  const editEnd = edit.start + edit.deleted;
  const delta = edit.inserted - edit.deleted;
  if (editEnd <= span.start) return { start: span.start + delta, end: span.end + delta };
  if (edit.start >= span.end) return span;
  return { start: Math.min(span.start, edit.start), end: editEnd <= span.end ? span.end + delta : edit.start + edit.inserted };
}

/** The text goes into the draft at the mapped caret; to the clipboard when the session changed or the box was cleared. */
export function resolveTranscriptCommit(input: TranscriptCommitInput): TranscriptCommit {
  const text = input.text.trim();
  if (text === "") return { kind: CommitKind.Noop };
  if (input.sessionChanged) return { kind: CommitKind.Clipboard, text };
  // A draft that was cleared while recording has no place left for the text.
  if (input.draft === "" && input.caret > 0) return { kind: CommitKind.Clipboard, text };
  const caret = Math.min(Math.max(mapCaret(input.caret, input.edits), 0), input.draft.length);
  const before = input.draft.slice(0, caret);
  const after = input.draft.slice(caret);
  const left = lastChar(before);
  const right = firstChar(after);
  const lead = needsSpaceBefore(left, text) ? " " : "";
  const trail = needsSpaceAfter(right, text) ? " " : "";
  const inserted = lead + text + trail;
  return { kind: CommitKind.Insert, draft: before + inserted + after, caret: caret + lead.length + text.length + trail.length };
}
