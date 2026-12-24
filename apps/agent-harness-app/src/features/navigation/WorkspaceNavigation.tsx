import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useClient } from "../../client/ClientProvider";
import { commitNavigation, installNavigationHandler, pathOfHash } from "../../router/Router";
import { createNavigationCommands } from "./Commands";
import { createWorkspaceNavigation } from "./Controller";
import { NavigationPhase, displayedNavigation } from "./State";
import type { NavigationState } from "./State";
import type { ResolvedWorkspace } from "./Routes";
import { CHATS_PATH, GLOBAL_WORKSPACE, newSessionPath, workspaceLayoutScope } from "./Routes";
import { PaneKind } from "../layout/Constants";
import { getLayout } from "../layout/LayoutStore";
import { NEW_SESSION_PATH } from "../../screens/sessions/paths";

type NavigationContext = { readonly state: NavigationState; readonly retry: () => void };
const Context = createContext<NavigationContext | null>(null);

export function WorkspaceNavigationProvider({ children, home = CHATS_PATH }: { children: ReactNode; home?: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const owner = useMemo(() => createWorkspaceNavigation(client, queries, commitNavigation), [client, queries, home]);
  const state = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  useEffect(() => {
    const commands = createNavigationCommands((command) => void owner.request(command.path, command.replace ? "replace" : "push"));
    const uninstall = installNavigationHandler((path, replace) => {
      const displayed = displayedNavigation(owner.snapshot());
      const route = displayed?.route;
      const scope = route?.kind === "workspace" || route?.kind === "new" ? route.scope : GLOBAL_WORKSPACE;
      commands.request(path === NEW_SESSION_PATH ? newSessionPath(scope) : path === "/" && home !== CHATS_PATH ? home : path, replace);
    });
    const onLocation = (): void => {
      const path = pathOfHash(window.location.hash);
      if (owner.snapshot().target !== path) void owner.request(path === "/" && home !== CHATS_PATH ? home : path, "observed");
    };
    window.addEventListener("hashchange", onLocation);
    window.addEventListener("popstate", onLocation);
    const initial = pathOfHash(window.location.hash);
    void owner.request(initial === "/" && home !== CHATS_PATH ? home : initial, "observed");
    return () => { uninstall(); commands.stop(); window.removeEventListener("hashchange", onLocation); window.removeEventListener("popstate", onLocation); owner.stop(); };
  }, [owner, home]);
  return <Context.Provider value={{ state, retry: owner.retry }}>{children}</Context.Provider>;
}
export const useWorkspaceNavigation = (): NavigationContext | null => useContext(Context);
export function useResolvedWorkspace(): ResolvedWorkspace | null {
  const nav = useWorkspaceNavigation();
  const displayed = nav === null ? null : displayedNavigation(nav.state);
  return displayed !== null && (displayed.route.kind === "workspace" || displayed.route.kind === "new") ? displayed.route : null;
}
export function useResolvedSession(): string | undefined {
  const workspace = useResolvedWorkspace();
  return workspace?.selection.kind === "session" ? workspace.selection.sessionId : undefined;
}
export function useFocusedWorkspaceSession(): string | undefined {
  const workspace = useResolvedWorkspace();
  if (workspace?.selection.kind !== "session") return undefined;
  const { paneId, sessionId } = workspace.selection;
  return paneId === undefined ? sessionId : getLayout(workspaceLayoutScope(workspace)).panes[paneId]?.sessionId ?? sessionId;
}
export function useFocusedChatSession(): string | undefined {
  const workspace = useResolvedWorkspace();
  if (workspace?.selection.kind !== "session") return undefined;
  const { paneId, sessionId } = workspace.selection;
  if (paneId === undefined) return sessionId;
  const ref = getLayout(workspaceLayoutScope(workspace)).panes[paneId];
  return ref?.kind === PaneKind.Chat ? ref.sessionId : undefined;
}
