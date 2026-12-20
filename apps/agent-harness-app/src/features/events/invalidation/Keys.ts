import type { QueryKey } from "@tanstack/react-query";

import { keys } from "../../../client/Query";

/** Every query the app holds: what a first look, a `gap` and a reconnect invalidate. */
export const EVERYTHING: readonly QueryKey[] = [keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all, keys.memory.all, keys.projects.all, keys.issues.all, keys.automation.all, keys.browser.all, keys.notifications.hookScripts];
export const SESSION: readonly QueryKey[] = [keys.sessions.all, keys.tree.all];
/** A session made, changed or deleted changes the chat counts and last activity the projects page shows (`projects.summaries`). */
export const SESSION_COUNTED: readonly QueryKey[] = [...SESSION, keys.projects.summaries];
export const PROJECT: readonly QueryKey[] = [keys.projects.all, ...SESSION, keys.issues.all];
/** What a turn boundary changes in the chat: the thread, timelines, turns, queue, session row, context meter and the lists. Not the git, settings, project or agent queries: their own events cover them. */
export const BOUNDARY: readonly QueryKey[] = keys.sessions.boundary;
export const TURN_ENDED: readonly QueryKey[] = [...BOUNDARY, keys.projects.summaries, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all];
export const DELEGATE: readonly QueryKey[] = [...BOUNDARY, keys.tree.all, keys.agents.all];
/** A session row changed (state, title): the row, the lists and the counts, not the thread or the git reads. */
export const SESSION_UPDATED: readonly QueryKey[] = [keys.sessions.lists, ["sessions", "get"], keys.tree.all, keys.projects.summaries];
/** The waiting messages changed: the queue chip, and the session row that shows the running state. */
export const QUEUE_CHANGED: readonly QueryKey[] = [["sessions", "queue"], ["sessions", "get"]];
/** A snapshot of the task folder was taken after a turn: the turn cards' changes and the branch view of every session. */
export const CHANGES_RECORDED: readonly QueryKey[] = keys.sessions.changesAll;
