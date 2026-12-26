import type { QueryKey } from "@tanstack/react-query";

import { keys } from "../../../client/Query";
import { labelKeys } from "../../labels/Model";

export const EVERYTHING: readonly QueryKey[] = [labelKeys.all, keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.subagents.all, keys.memory.all, keys.projects.all, keys.issues.all, keys.automation.all, keys.browser.all, keys.notifications.hookScripts];
export const SESSION: readonly QueryKey[] = [keys.sessions.all, keys.tree.all];
export const SESSION_COUNTED: readonly QueryKey[] = [...SESSION, keys.projects.summaries];
export const PROJECT: readonly QueryKey[] = [keys.projects.all, ...SESSION, keys.issues.all];
export const BOUNDARY: readonly QueryKey[] = keys.sessions.boundary;
export const TURN_ENDED: readonly QueryKey[] = [...BOUNDARY, keys.projects.summaries, keys.approvals.all, keys.usage.all, keys.tree.all, keys.subagents.all, keys.sessions.activity];
export const ASSIGNMENT: readonly QueryKey[] = [...BOUNDARY, keys.tree.all, keys.subagents.all, keys.sessions.activity];
export const SESSION_UPDATED: readonly QueryKey[] = [keys.sessions.lists, ["sessions", "get"], keys.tree.all, keys.projects.summaries];
export const QUEUE_CHANGED: readonly QueryKey[] = [keys.sessions.lists, ["sessions", "queue"], ["sessions", "get"]];
export const CHANGES_RECORDED: readonly QueryKey[] = [...keys.sessions.changesAll, keys.git.status, keys.git.diff];
