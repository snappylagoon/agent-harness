import { LayoutScopeKind } from "../layout/Constants";
import type { LayoutScope } from "../layout/Layout";

export const WorkspaceRouteKind = { Workspace: "workspace", New: "new", Projects: "projects", LegacySession: "legacy_session", LegacyBoard: "legacy_board", Auxiliary: "auxiliary", Invalid: "invalid" } as const;
export const CHATS_PATH = "/chats";
export const PROJECTS_PATH = "/projects";
/** The last segment of the full-width Issues screen of a project (`/projects/:projectId/issues`). */
export const PROJECT_ISSUES_SEGMENT = "issues";
export type WorkspaceScope =
  | { readonly kind: typeof LayoutScopeKind.Global; readonly id: "" }
  | { readonly kind: typeof LayoutScopeKind.Project | typeof LayoutScopeKind.Domain; readonly id: string };
type WorkspaceDomain = { readonly segment: string; readonly kind: LayoutScopeKind; readonly sessions: boolean };
const workspaceDomains: readonly WorkspaceDomain[] = [
  { segment: "chats", kind: LayoutScopeKind.Global, sessions: true },
  { segment: "projects", kind: LayoutScopeKind.Project, sessions: true },
];
export const GLOBAL_WORKSPACE: WorkspaceScope = { kind: LayoutScopeKind.Global, id: "" };
export const SessionPlacement = { Tab: "center", Left: "left", Right: "right", Above: "top", Below: "bottom" } as const;
export type SessionPlacement = (typeof SessionPlacement)[keyof typeof SessionPlacement];
export const sessionDropPath = (sessionId: string, placement: SessionPlacement, near?: string): string => `/sessions/${encodeURIComponent(sessionId)}?placement=${placement}${near === undefined ? "" : `&near=${encodeURIComponent(near)}`}`;
export const GRID_PARAM = "grid";
export const DRAFT_PANE_PARAM = "from_draft";
const NEW_SESSION_TYPE_PARAM = "session_type";
export const sessionsGridPath = (sessionIds: readonly string[]): string | null => sessionIds[0] === undefined ? null : `${sessionDropPath(sessionIds[0], SessionPlacement.Right)}&${GRID_PARAM}=1${sessionIds.slice(1).map((id) => `&beside_session=${encodeURIComponent(id)}`).join("")}`;
export type WorkspaceSelection = { readonly kind: "session"; readonly sessionId: string; readonly paneId?: string } | { readonly kind: "pane"; readonly paneId: string } | { readonly kind: "restore" };
export type ParsedWorkspaceRoute =
  | { readonly kind: "workspace"; readonly scope: WorkspaceScope; readonly selection: WorkspaceSelection }
  | { readonly kind: "new"; readonly scope: WorkspaceScope; readonly selection: { readonly kind: "restore" }; readonly sessionType?: string }
  | { readonly kind: "projects" | "legacy_board" | "auxiliary" | "invalid" }
  | { readonly kind: "legacy_session"; readonly sessionId: string };
export type ResolvedWorkspace = Extract<ParsedWorkspaceRoute, { kind: "workspace" | "new" }>;

export const workspacePath = (scope: LayoutScope): string => {
  if (scope.kind === LayoutScopeKind.Global) return CHATS_PATH;
  if (scope.kind === LayoutScopeKind.Project) return `${PROJECTS_PATH}/${encodeURIComponent(scope.id)}`;
  return `/${encodeURIComponent(scope.id)}`;
};
export const sessionPath = (scope: LayoutScope, sessionId: string): string => `${workspacePath(scope)}/sessions/${encodeURIComponent(sessionId)}`;
export const panePath = (scope: LayoutScope, paneId: string): string =>
  `${scope.sessionId === undefined ? workspacePath(scope) : sessionPath(scope, scope.sessionId)}?pane=${encodeURIComponent(paneId)}`;
export const workspaceLayoutScope = (route: ResolvedWorkspace): LayoutScope => route.selection.kind === "session"
  ? { ...route.scope, sessionId: route.selection.sessionId }
  : route.scope;

export function sessionPaneRequestPath(scope: LayoutScope, ids: readonly string[], placement: SessionPlacement, grid = false): string | null {
  if (scope.sessionId === undefined || ids.length === 0) return null;
  const params = new URLSearchParams({ placement });
  if (grid) params.set(GRID_PARAM, "1");
  for (const id of ids) params.append("beside_session", id);
  return `${sessionPath(scope, scope.sessionId)}?${params}`;
}
export const newSessionPath = (scope: LayoutScope, sessionType?: string): string => {
  const domain = scope.kind === LayoutScopeKind.Domain ? workspaceDomains.find(({ segment }) => segment === scope.id) : undefined;
  const path = `${scope.kind === LayoutScopeKind.Domain && domain?.sessions !== true ? CHATS_PATH : workspacePath(scope)}/new`;
  return sessionType === undefined ? path : `${path}?${NEW_SESSION_TYPE_PARAM}=${encodeURIComponent(sessionType)}`;
};

export function parseWorkspaceRoute(path: string): ParsedWorkspaceRoute {
  try {
    const [pathname, query = ""] = path.split("?");
    const parts = (pathname ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    if (parts.some((part) => part.trim() === "")) return { kind: WorkspaceRouteKind.Invalid };
    const params = new URLSearchParams(query);
    const newRoute = (scope: WorkspaceScope): ParsedWorkspaceRoute => {
      const sessionType = params.get(NEW_SESSION_TYPE_PARAM)?.trim();
      return { kind: WorkspaceRouteKind.New, scope, selection: { kind: "restore" }, ...(sessionType ? { sessionType } : {}) };
    };
    if (parts[0] === "sessions") {
      if (parts.length === 1) return newRoute(GLOBAL_WORKSPACE);
      if (parts.length === 2 && parts[1] !== "all") return { kind: WorkspaceRouteKind.LegacySession, sessionId: parts[1]! };
    }
    if (parts.length === 1 && parts[0] === "board") return { kind: WorkspaceRouteKind.LegacyBoard };
    if (parts.length === 1 && parts[0] === "projects") return { kind: WorkspaceRouteKind.Projects };
    const domain = workspaceDomains.find(({ segment }) => segment === parts[0]);
    if (domain === undefined) return { kind: WorkspaceRouteKind.Auxiliary };
    const scope: WorkspaceScope = domain.kind === LayoutScopeKind.Global ? GLOBAL_WORKSPACE : { kind: domain.kind, id: domain.kind === LayoutScopeKind.Project ? parts[1]! : domain.segment };
    const rest = parts.slice(scope.kind === LayoutScopeKind.Project ? 2 : 1);
    if (domain.sessions && rest.length === 1 && rest[0] === "new") return newRoute(scope);
    if (domain.sessions && rest.length === 2 && rest[0] === "sessions") {
      const paneId = params.get("pane");
      return { kind: WorkspaceRouteKind.Workspace, scope, selection: { kind: "session", sessionId: rest[1]!, ...(paneId === null ? {} : { paneId }) } };
    }
    if (scope.kind === LayoutScopeKind.Project && rest.length === 1 && rest[0] === PROJECT_ISSUES_SEGMENT) return { kind: WorkspaceRouteKind.Auxiliary };
    if (rest.length !== 0) return { kind: WorkspaceRouteKind.Invalid };
    const pane = params.get("pane");
    return { kind: WorkspaceRouteKind.Workspace, scope, selection: pane === null ? { kind: "restore" } : { kind: "pane", paneId: pane } };
  } catch {
    return { kind: WorkspaceRouteKind.Invalid };
  }
}
