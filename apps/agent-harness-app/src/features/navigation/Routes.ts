import { LayoutScopeKind } from "../layout/Constants";
import type { LayoutScope } from "../layout/Layout";

export const WorkspaceRouteKind = { Workspace: "workspace", New: "new", Projects: "projects", LegacySession: "legacy_session", LegacyBoard: "legacy_board", Auxiliary: "auxiliary", Invalid: "invalid" } as const;
export const CHATS_PATH = "/chats";
export const PROJECTS_PATH = "/projects";
export type WorkspaceScope = { readonly kind: typeof LayoutScopeKind.Global; readonly id: "" } | { readonly kind: typeof LayoutScopeKind.Project; readonly id: string };
export const GLOBAL_WORKSPACE: WorkspaceScope = { kind: LayoutScopeKind.Global, id: "" };
export const SessionPlacement = { Tab: "center", Left: "left", Right: "right", Above: "top", Below: "bottom" } as const;
export type SessionPlacement = (typeof SessionPlacement)[keyof typeof SessionPlacement];
export const sessionDropPath = (sessionId: string, placement: SessionPlacement, near?: string): string => `/sessions/${encodeURIComponent(sessionId)}?placement=${placement}${near === undefined ? "" : `&near=${encodeURIComponent(near)}`}`;
/** The address of "open these sessions as a grid in one split region beside the focused chat" (`features/layout/SplitGrid.ts`): the first is the route's session, the rest ride as `beside_session`. */
export const GRID_PARAM = "grid";
export const sessionsGridPath = (sessionIds: readonly string[]): string | null => sessionIds[0] === undefined ? null : `${sessionDropPath(sessionIds[0], SessionPlacement.Right)}&${GRID_PARAM}=1${sessionIds.slice(1).map((id) => `&beside_session=${encodeURIComponent(id)}`).join("")}`;
export type WorkspaceSelection = { readonly kind: "session"; readonly sessionId: string } | { readonly kind: "pane"; readonly paneId: string } | { readonly kind: "restore" };
export type ParsedWorkspaceRoute =
  | { readonly kind: "workspace"; readonly scope: WorkspaceScope; readonly selection: WorkspaceSelection }
  | { readonly kind: "new"; readonly scope: WorkspaceScope; readonly selection: { readonly kind: "restore" } }
  | { readonly kind: "projects" | "legacy_board" | "auxiliary" | "invalid" }
  | { readonly kind: "legacy_session"; readonly sessionId: string };
export type ResolvedWorkspace = Extract<ParsedWorkspaceRoute, { kind: "workspace" | "new" }>;

export const workspacePath = (scope: LayoutScope): string => scope.kind === LayoutScopeKind.Global ? CHATS_PATH : `${PROJECTS_PATH}/${encodeURIComponent(scope.id)}`;
export const sessionPath = (scope: LayoutScope, sessionId: string): string => `${workspacePath(scope)}/sessions/${encodeURIComponent(sessionId)}`;
export const panePath = (scope: LayoutScope, paneId: string): string => `${workspacePath(scope)}?pane=${encodeURIComponent(paneId)}`;
export const newSessionPath = (scope: LayoutScope): string => `${workspacePath(scope)}/new`;

/** Decode once at the route boundary. Invalid escapes are an address error, never a render exception. */
export function parseWorkspaceRoute(path: string): ParsedWorkspaceRoute {
  try {
    const [pathname, query = ""] = path.split("?");
    const parts = (pathname ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    if (parts.some((part) => part.trim() === "")) return { kind: WorkspaceRouteKind.Invalid };
    const params = new URLSearchParams(query);
    if (parts[0] === "sessions") {
      if (parts.length === 1) return { kind: WorkspaceRouteKind.New, scope: GLOBAL_WORKSPACE, selection: { kind: "restore" } };
      if (parts.length === 2 && parts[1] !== "all") return { kind: WorkspaceRouteKind.LegacySession, sessionId: parts[1]! };
    }
    if (parts.length === 1 && parts[0] === "board") return { kind: WorkspaceRouteKind.LegacyBoard };
    if (parts.length === 1 && parts[0] === "projects") return { kind: WorkspaceRouteKind.Projects };
    if (parts[0] !== "chats" && parts[0] !== "projects") return { kind: WorkspaceRouteKind.Auxiliary };
    const scope: WorkspaceScope = parts[0] === "chats" ? GLOBAL_WORKSPACE : { kind: LayoutScopeKind.Project, id: parts[1]! };
    const rest = parts.slice(scope.kind === LayoutScopeKind.Global ? 1 : 2);
    if (rest.length === 1 && rest[0] === "new") return { kind: WorkspaceRouteKind.New, scope, selection: { kind: "restore" } };
    if (rest.length === 2 && rest[0] === "sessions") return { kind: WorkspaceRouteKind.Workspace, scope, selection: { kind: "session", sessionId: rest[1]! } };
    if (rest.length !== 0) return { kind: WorkspaceRouteKind.Invalid };
    const pane = params.get("pane");
    return { kind: WorkspaceRouteKind.Workspace, scope, selection: pane === null ? { kind: "restore" } : { kind: "pane", paneId: pane } };
  } catch {
    return { kind: WorkspaceRouteKind.Invalid };
  }
}
