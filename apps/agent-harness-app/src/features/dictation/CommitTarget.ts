// Glue between a draft box and `resolveTranscriptCommit`: records the caret when recording starts, logs every edit made to the draft meanwhile,
// and puts the final text where it belongs (into the draft, onto the clipboard, or nowhere). No DOM: the owner passes the draft in and out.
import { CommitKind, resolveTranscriptCommit, type DraftEdit } from "./Commit";

/** The one edit that turns `previous` into `next`: common prefix and suffix are kept; null when nothing changed. */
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
  /** Recording starts: the caret now (the box's `selectionStart`) and the draft now. */
  begin(caret: number): void;
  /** The draft changed while recording (call on every input of the box). */
  track(draft: string): void;
  /** Recording is over: place `text`. `sessionChanged` is true when the person moved to another session meanwhile. */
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
