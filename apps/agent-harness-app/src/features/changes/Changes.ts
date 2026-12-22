import { isAgentError } from "@agent-harness/client-sdk";
import { lineDiff } from "@agent-harness/client-sdk";
import type { DiffLine, MethodResult } from "@agent-harness/client-sdk";

import { AiErrorCode } from "../../../../../packages/core/src/ErrorCodes";


type ListResult = MethodResult<"sessions.turn_changes.list">;
type DiffResult = MethodResult<"sessions.turn_changes.diff">;
export type TurnChanges = Exclude<ListResult, { off: string }>["turns"][number];
export type ChangedFile = TurnChanges["files"][number];
export type DiffFile = Exclude<DiffResult, { off: string }>["files"][number];
export type Hunk = DiffFile["hunks"][number];

/** Two texts as one diff file with one hunk of every line, so a text (not a file of a turn) can use the shared diff view. */
export function textDiffFile(path: string, before: string, after: string): DiffFile {
  const lines = lineDiff(before, after);
  const removed = lines.filter((line) => line.kind === "removed").length;
  const added = lines.filter((line) => line.kind === "added").length;
  const same = lines.length - removed - added;
  return { path, status: "modified", binary: false, added, removed, hunks: [{ header: `@@ -1,${same + removed} +1,${same + added} @@`, lines }] };
}

export const TASK_FOLDER_REQUIRED_TEXT = "Restoring files needs a workspace; this session works in a shared folder";

export const UNDO_LIST_CAP = 8;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export function chipText(turn: Pick<TurnChanges, "files" | "added" | "removed">): string | null {
  if (turn.files.length === 0) {
    return null;
  }
  const counted = turn.files.some((file) => file.added !== null);
  return `${plural(turn.files.length, "file")} ${counted ? `+${turn.added} -${turn.removed}` : "binary"}`;
}

export const countsText = (file: Pick<ChangedFile, "added" | "removed">): string => (file.added === null || file.removed === null ? "binary" : `+${file.added} -${file.removed}`);

export function statusLabel(file: Pick<ChangedFile, "status" | "from">): string {
  return file.status === "renamed" && file.from !== undefined ? `renamed from ${file.from}` : file.status;
}

const OFF_TEXT: Readonly<Record<string, string>> = {
  no_folder: "This session has no working folder, so there is nothing to track.",
  home_or_root: "The working folder is your home folder or a drive root: changes are not tracked there.",
  too_many_files: "The working folder has too many files to track.",
  disabled: "Tracking changes is turned off.",
  git_failed: "Git could not record the changes of this folder.",
};

export const offMessage = (reason: string, detail?: string): string => {
  const text = OFF_TEXT[reason] ?? `Changes are not available (${reason}).`;
  return detail === undefined || detail === "" ? text : `${text} ${detail}`;
};

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export function conflictMessage(error: unknown): string | null {
  if (isAgentError(error) && error.code === AiErrorCode.TaskFolderRequired) {
    return TASK_FOLDER_REQUIRED_TEXT;
  }
  if (!isAgentError(error) || error.code !== AiErrorCode.TurnChangesConflict) {
    return null;
  }
  const conflicts = asStrings(error.details?.["conflicts"]);
  const overlap = asStrings(error.details?.["overlap"]);
  if (overlap.length > 0) {
    return `Nothing was undone: ${plural(overlap.length, "other session")} works in the same folder.`;
  }
  if (conflicts.length > 0) {
    return `Nothing was undone: ${plural(conflicts.length, "file")} changed since this turn: ${listNames(conflicts)}.`;
  }
  return "Nothing was undone: a later turn is still running. Try again when it has ended.";
}

function listNames(names: readonly string[]): string {
  const shown = names.slice(0, UNDO_LIST_CAP).join(", ");
  return names.length > UNDO_LIST_CAP ? `${shown} +${names.length - UNDO_LIST_CAP} more` : shown;
}

export function undoConfirmText(files: readonly string[], after: boolean): string {
  const names = files.length === 0 ? "no files" : listNames(files);
  return `${after ? "Put back this turn and every later turn" : "Put back this turn"}: ${names}. Changes made to these files since will be refused, not overwritten.`;
}

export function undoFiles(turns: readonly TurnChanges[], turnId: string, after: boolean): string[] {
  const at = turns.findIndex((turn) => turn.turnId === turnId);
  if (at < 0) {
    return [];
  }
  const range = after ? turns.slice(0, at + 1) : [turns[at]!];
  return [...new Set(range.flatMap((turn) => turn.files.map((file) => file.path)))];
}

export type DiffRow = DiffLine & { readonly header?: true };

export function hunkRows(file: Pick<DiffFile, "hunks">): DiffRow[] {
  return file.hunks.flatMap((hunk) => [{ kind: "same" as const, text: hunk.header, header: true as const }, ...hunk.lines.map((line) => ({ kind: line.kind, text: line.text }))]);
}

export function languageOf(path: string): string | null {
  const dot = path.lastIndexOf(".");
  return dot < 0 || dot === path.length - 1 ? null : path.slice(dot + 1).toLowerCase();
}
