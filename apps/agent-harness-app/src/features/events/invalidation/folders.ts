import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

// The folder lists: a chat's list or flag changed (the event names the session, the prefix covers every chat's list), or the library changed (every chat's rows may show another origin).
export const FOLDER_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.SessionFoldersChanged]: [keys.sessionFoldersAll],
  [EventType.WorkspaceFoldersChanged]: [keys.workspaceFolders, keys.sessionFoldersAll],
};
