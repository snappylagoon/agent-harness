import type { MethodResult } from "@agent-harness/client-sdk";
import { FolderOrigin } from "@agent-harness/core/SessionFolders";

// The pure part of the folders given to the file tools (the Folders tab of the settings, the "+" menu's Add folder): what each access means, in the words the
// person reads.

export type GivenFolder = MethodResult<"workspace.folders.list">["items"][number];
export type FolderAccess = GivenFolder["access"];

/** One row of a chat's folder list (`session.folders.list`): the path, its access and where it comes from. */
export type SessionFolder = MethodResult<"session.folders.list">["items"][number];

/** The badge of a row of a chat's list. */
export const ORIGIN_LABEL: Readonly<Record<FolderOrigin, string>> = { [FolderOrigin.Global]: "Global", [FolderOrigin.Chat]: "This chat" };

/** The kind of the project a folder is in, as the person reads it. */
export const KIND_LABEL: Readonly<Record<NonNullable<GivenFolder["project"]>["kind"], string>> = { coding: "Coding", folder: "Folder" };

export const ACCESS_LABEL: Readonly<Record<FolderAccess, string>> = { ask: "Ask before writing", full: "Full access" };

export const ACCESS_LEGEND: Readonly<Record<FolderAccess, string>> = {
  ask: "The model reads here freely. A write or an edit asks first, and you can allow it once, for the turn or for the session.",
  full: "The model reads here freely and writes or edits here without asking. Only give this to a folder you trust it with.",
};

/** The folder's own name for a toast: the last part of its path. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  return parts[parts.length - 1] ?? path;
}
