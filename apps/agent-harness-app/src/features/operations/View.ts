import { hashParam } from "../../lib/Hash";


export const SessionsView = { General: "general", Operations: "operations", Archived: "archived" } as const;
export type SessionsView = (typeof SessionsView)[keyof typeof SessionsView];
export const SESSIONS_VIEWS: readonly SessionsView[] = Object.values(SessionsView);

export const VIEW_PARAM = "view";

export function viewFromAddress(address: string | null | undefined): SessionsView {
  const value = address === null || address === undefined ? null : hashParam(VIEW_PARAM, address.includes("?") ? address : `?${address.replace(/^\?/, "")}`);
  return SESSIONS_VIEWS.find((view) => view === value) ?? SessionsView.General;
}

export const viewQueryValue = (view: SessionsView): string | null => (view === SessionsView.General ? null : view);
