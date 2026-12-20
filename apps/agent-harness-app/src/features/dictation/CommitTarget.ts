import { CommitKind, insertPhraseAt, mapCaret, resolveTranscriptCommit, type DraftEdit, type Span } from "./Commit";

export function diffEdit(previous: string, next: string): DraftEdit | null {
  if (previous === next) return null;
  const max = Math.min(previous.length, next.length);
  let start = 0;
  while (start < max && previous[start] === next[start]) start++;
  let suffix = 0;
  while (suffix < max - start && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  return { start, deleted: previous.length - start - suffix, inserted: next.length - start - suffix };
}

export const CommitOutcome = { Inserted: "inserted", Copied: "copied", CopyFailed: "copy_failed", Nothing: "nothing" } as const;
export type CommitOutcome = (typeof CommitOutcome)[keyof typeof CommitOutcome];

export interface CommitTargetDeps {
  getDraft(): string;
  setDraft(draft: string, caret: number): void;
  clipboard?: { writeText(text: string): Promise<void> };
}

export interface CommitTarget {
  begin(caret: number): void;
  track(draft: string): DraftEdit | null;
  insertLive(text: string, at: Span | null, sessionChanged: boolean): Span | null;
  apply(text: string, sessionChanged: boolean): Promise<CommitOutcome>;
}

export function createCommitTarget(deps: CommitTargetDeps): CommitTarget {
  let caret = 0;
  let last = "";
  let edits: DraftEdit[] = [];
  return {
    begin(at) {
      caret = at;
      last = deps.getDraft();
      edits = [];
    },
    track(draft) {
      const edit = diffEdit(last, draft);
      last = draft;
      if (edit !== null) edits.push(edit);
      return edit;
    },
    insertLive(text, at, sessionChanged) {
      const draft = deps.getDraft();
      if (sessionChanged || (draft === "" && (at !== null || caret > 0))) return null;
      const index = at === null ? mapCaret(caret, edits) : at.end;
      const insert = insertPhraseAt(draft, index, text);
      deps.setDraft(insert.draft, insert.caret);
      last = insert.draft;
      return { start: insert.start, end: insert.end };
    },
    async apply(text, sessionChanged) {
      const commit = resolveTranscriptCommit({ draft: deps.getDraft(), caret, edits, text, sessionChanged });
      if (commit.kind === CommitKind.Noop) return CommitOutcome.Nothing;
      if (commit.kind === CommitKind.Insert) {
        deps.setDraft(commit.draft, commit.caret);
        last = commit.draft;
        return CommitOutcome.Inserted;
      }
      const clipboard = deps.clipboard ?? (typeof navigator === "undefined" ? undefined : navigator.clipboard);
      if (clipboard === undefined) return CommitOutcome.CopyFailed;
      try {
        await clipboard.writeText(commit.text);
        return CommitOutcome.Copied;
      } catch {
        return CommitOutcome.CopyFailed;
      }
    },
  };
}
