import { hashParam } from "../../lib/Hash";


export const SessionsView = { General: "general", Memory: "memory", Compaction: "compaction", Summaries: "summaries", Title: "title", Decisions: "decisions", Catalogue: "catalogue", Hooks: "hooks", Archived: "archived" } as const;
export type SessionsView = (typeof SessionsView)[keyof typeof SessionsView];
export const SESSIONS_VIEWS: readonly SessionsView[] = Object.values(SessionsView);

export const VIEW_PARAM = "view";
export const LEGACY_HOOKS_TAB = "session-hooks";

export function viewFromAddress(address: string | null | undefined): SessionsView {
  if (address == null) return SessionsView.General;
  const query = address.includes("?") ? address : `?${address}`;
  if (hashParam("tab", query) === LEGACY_HOOKS_TAB) return SessionsView.Hooks;
  const value = hashParam(VIEW_PARAM, query);
  return SESSIONS_VIEWS.find((view) => view === value) ?? SessionsView.General;
}

export const viewQueryValue = (view: SessionsView): string | null => (view === SessionsView.General ? null : view);
