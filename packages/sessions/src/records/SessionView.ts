import type { Init } from "./Init";

/**
 * When a person last opened a session (`session_views`): one row per session and viewer, written by `sessions.mark_seen`. The
 * Agents pane compares it with the end of a delegate's turn (`done` before it, `idle` after). A table of its own: the schema
 * only adds tables, so it is not a column of `sessions`.
 */
export type SessionView = {
  tenant: string;
  sessionId: string;
  viewerId: string;
  viewedAt: Date;
};

export function newSessionView(init: Init<SessionView, "tenant" | "sessionId" | "viewerId" | "viewedAt">): SessionView {
  return { ...init };
}
