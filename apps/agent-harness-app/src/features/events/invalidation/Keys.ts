import type { QueryKey } from "@tanstack/react-query";

import { keys } from "../../../client/Query";

/** Every query the app holds: what a first look, a `gap` and a reconnect invalidate. */
export const EVERYTHING: readonly QueryKey[] = [keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all, keys.memory.all, keys.projects.all, keys.issues.all, keys.automation.all, keys.browser.all];
export const SESSION: readonly QueryKey[] = [keys.sessions.all, keys.tree.all];
/** A session made, changed or deleted changes the chat counts and last activity the projects page shows (`projects.summaries`). */
export const SESSION_COUNTED: readonly QueryKey[] = [...SESSION, keys.projects.summaries];
export const PROJECT: readonly QueryKey[] = [keys.projects.all, ...SESSION, keys.issues.all];
export const TURN_ENDED: readonly QueryKey[] = [keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all];
export const DELEGATE: readonly QueryKey[] = [keys.sessions.all, keys.tree.all, keys.agents.all];
