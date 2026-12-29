import { useMemo } from "react";

import { assertNever } from "@agent-harness/client-sdk";
import { readPreference, usePreference, writePreference } from "./ScopedPreference";
import { useWhoami } from "./Whoami";

export type SessionFolder = { readonly id: string; readonly name: string; readonly collapsed: boolean; readonly sessionIds: readonly string[] };

export const FolderEventKind = { Grouped: "grouped", Added: "added", Removed: "removed", Renamed: "renamed", Deleted: "deleted", Toggled: "toggled" } as const;

export type FolderEvent =
  | { readonly kind: typeof FolderEventKind.Grouped; readonly folderId: string; readonly targetId: string; readonly sourceId: string }
  | { readonly kind: typeof FolderEventKind.Added; readonly folderId: string; readonly sessionId: string }
  | { readonly kind: typeof FolderEventKind.Removed; readonly sessionId: string }
  | { readonly kind: typeof FolderEventKind.Renamed; readonly folderId: string; readonly name: string }
  | { readonly kind: typeof FolderEventKind.Deleted; readonly folderId: string }
  | { readonly kind: typeof FolderEventKind.Toggled; readonly folderId: string };

export const folderOf = (folders: readonly SessionFolder[], sessionId: string): SessionFolder | undefined =>
  folders.find((folder) => folder.sessionIds.includes(sessionId));

/** Takes sessions out of every folder; a folder left with none goes away. */
const without = (folders: readonly SessionFolder[], ids: readonly string[]): readonly SessionFolder[] => {
  if (!folders.some((folder) => folder.sessionIds.some((id) => ids.includes(id)))) return folders;
  return folders.flatMap((folder) => {
    const sessionIds = folder.sessionIds.filter((id) => !ids.includes(id));
    return sessionIds.length === 0 ? [] : [{ ...folder, sessionIds }];
  });
};

const nextName = (folders: readonly SessionFolder[]): string => {
  const names = new Set(folders.map((folder) => folder.name));
  let name = "New folder";
  for (let n = 2; names.has(name); n += 1) name = `New folder ${n}`;
  return name;
};

const update = (folders: readonly SessionFolder[], id: string, change: (folder: SessionFolder) => SessionFolder): readonly SessionFolder[] =>
  folders.some((folder) => folder.id === id) ? folders.map((folder) => (folder.id === id ? change(folder) : folder)) : folders;

/** A session is in at most one folder. An event that names a folder that is gone changes nothing. */
export function foldersTransition(folders: readonly SessionFolder[], event: FolderEvent): readonly SessionFolder[] {
  switch (event.kind) {
    case FolderEventKind.Grouped: {
      if (event.sourceId === event.targetId) return folders;
      const rest = without(folders, [event.sourceId, event.targetId]);
      return [...rest, { id: event.folderId, name: nextName(rest), collapsed: false, sessionIds: [event.targetId, event.sourceId] }];
    }
    case FolderEventKind.Added: {
      const target = folders.find((folder) => folder.id === event.folderId);
      if (target === undefined || target.sessionIds.includes(event.sessionId)) return folders;
      return update(without(folders, [event.sessionId]), target.id, (folder) => ({ ...folder, collapsed: false, sessionIds: [...folder.sessionIds, event.sessionId] }));
    }
    case FolderEventKind.Removed:
      return without(folders, [event.sessionId]);
    case FolderEventKind.Renamed: {
      const name = event.name.trim();
      return name === "" ? folders : update(folders, event.folderId, (folder) => ({ ...folder, name }));
    }
    case FolderEventKind.Deleted:
      return folders.filter((folder) => folder.id !== event.folderId);
    case FolderEventKind.Toggled:
      return update(folders, event.folderId, (folder) => ({ ...folder, collapsed: !folder.collapsed }));
    default:
      return assertNever(event, "folder event");
  }
}

export function decodeFolders(value: string | null): readonly SessionFolder[] {
  try {
    const stored: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter((folder): folder is SessionFolder =>
      folder !== null && typeof folder === "object" && typeof folder.id === "string" && typeof folder.name === "string" &&
      typeof folder.collapsed === "boolean" && Array.isArray(folder.sessionIds) && folder.sessionIds.every((id: unknown) => typeof id === "string"));
  } catch {
    return [];
  }
}

/** The folders of one person in one scope, kept like the pins. */
export function useSessionFolders(projectId: string | null) {
  const userId = useWhoami();
  const key = "agent-harness-app.session-folders." + JSON.stringify([userId, projectId]);
  const value = usePreference(key);
  const folders = useMemo(() => decodeFolders(value), [value]);
  const send = (event: FolderEvent): void => {
    if (userId === null) return;
    const current = decodeFolders(readPreference(key));
    const next = foldersTransition(current, event);
    if (next !== current) writePreference(key, JSON.stringify(next));
  };
  return { folders, send };
}
