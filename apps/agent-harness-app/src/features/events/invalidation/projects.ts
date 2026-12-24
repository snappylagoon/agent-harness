import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";
import { PROJECT, SESSION } from "./Keys";

export const PROJECT_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.ProjectCreated]: [keys.projects.all],
  [EventType.TaskFolderCreated]: [keys.projects.all],
  [EventType.TaskFolderChanged]: [keys.projects.all],
  [EventType.TaskFolderRemoved]: [keys.projects.all, ...SESSION],
  [EventType.ProjectWorktreesChanged]: [keys.projects.all],
  [EventType.ProjectBranchSwitched]: [keys.projects.all, ...SESSION],
  [EventType.SessionBranchSwitched]: [keys.projects.all, ...SESSION],
  [EventType.GitWorkingTreeChanged]: [keys.git.status, keys.git.diff, keys.git.pr.all, keys.git.issues.all, keys.projects.branchHistoryAll, keys.sessions.branchHistoryAll],
  [EventType.ProjectUpdated]: [keys.projects.all, ...SESSION],
  [EventType.ProjectDeleted]: PROJECT,
  [EventType.SessionProjectChanged]: PROJECT,
  [EventType.ProjectPeopleChanged]: PROJECT,
};
