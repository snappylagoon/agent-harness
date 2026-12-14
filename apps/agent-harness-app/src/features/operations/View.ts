import { hashParam } from "../../lib/Hash";

// The views of the Sessions settings page: the address keeps the chosen one (`/settings?tab=types&view=operations`).

export const SessionsView = { General: "general", Operations: "operations", Archived: "archived" } as const;
export type SessionsView = (typeof SessionsView)[keyof typeof SessionsView];
export const SESSIONS_VIEWS: readonly SessionsView[] = Object.values(SessionsView);

export const VIEW_PARAM = "view";

/** The view an address names (the query's `view`, or a hash with a query); anything else is the general one. */
export function viewFromAddress(address: string | null | undefined): SessionsView {
  const value = address === null || address === undefined ? null : hashParam(VIEW_PARAM, address.includes("?") ? address : `?${address.replace(/^\?/, "")}`);
  return SESSIONS_VIEWS.find((view) => view === value) ?? SessionsView.General;
}

/** The query value of a view: the general one is the default and is left out of the address. */
export const viewQueryValue = (view: SessionsView): string | null => (view === SessionsView.General ? null : view);
