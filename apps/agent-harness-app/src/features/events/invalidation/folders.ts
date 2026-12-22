import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const FOLDER_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.SessionFoldersChanged]: [keys.sessionFoldersAll, keys.sessions.workspaceAll],
  [EventType.WorkspaceFoldersChanged]: [keys.workspaceFolders, keys.sessionFoldersAll, keys.sessions.workspaceAll],
};
