import { isAgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { AgentClient } from "@agent-harness/client-sdk";
import type { QueryClient } from "@tanstack/react-query";
import { keys } from "../../client/Query";
import { readPluginState, writePluginState } from "../../lib/PluginState";
import { Axis, LayoutScopeKind, PaneKind } from "../layout/Constants";
import { SessionActivation, activateSession, closePane, focusPane, groupsOf, isDraftPane, newChatPaneId, openDraftPane, openPane, openSessionPane, sessionPaneOf, splitActive, updatePaneRef } from "../layout/Layout";
import { openGrid } from "../layout/SplitGrid";
import { isTaskBoardAvailable } from "../board/Available";
import { projectTasksPaneId } from "../layout/ProjectTasksIdentity";
import type { LayoutDoc, LayoutScope } from "../layout/Layout";
import { getLayout, observeLayouts, relocateSessionPanes, updateLayout } from "../layout/LayoutStore";
import { isPending } from "../chat/PendingSession";
import { rootScopeQuery } from "../sessions/RootSession";
import { NavigationEventKind, NavigationPhase, displayedNavigation, navigationTransition } from "./State";
import type { NavigationState } from "./State";
import { CHATS_PATH, GLOBAL_WORKSPACE, GRID_PARAM, PROJECTS_PATH, SessionPlacement, WorkspaceRouteKind, newSessionPath, panePath, parseWorkspaceRoute, sessionPath, workspacePath } from "./Routes";
import type { ParsedWorkspaceRoute, WorkspaceScope } from "./Routes";

/** Background refresh: the quiet time that joins a burst of invalidations, and the pauses before the (at most two) retries of a failed refresh. */
export const refreshTiming = { debounceMs: 1_500, retryMs: [1_000, 3_000] as readonly number[] };
const RESUME_KEY = "navigation.last_route";
export type HistoryMode = "push" | "replace" | "observed";
export const selectionPath = (doc: LayoutDoc): string => {
  const ref = doc.active === null ? undefined : doc.panes[doc.active];
  if (isDraftPane(ref)) return newSessionPath(doc.scope);
  return ref?.kind === PaneKind.Chat && ref.sessionId !== undefined ? sessionPath(doc.scope, ref.sessionId) : doc.active === null ? workspacePath(doc.scope) : panePath(doc.scope, doc.active);
};
export function resumePath(): string {
  const saved = readPluginState<unknown>("app", RESUME_KEY) ?? readPluginState<unknown>("app", "dock.last");
  if (typeof saved === "string" && saved.startsWith("/") && !saved.startsWith("//") && [WorkspaceRouteKind.Workspace, WorkspaceRouteKind.New, WorkspaceRouteKind.Projects, WorkspaceRouteKind.LegacySession].some((kind) => kind === parseWorkspaceRoute(saved).kind)) return saved;
  try {
    const project = localStorage.getItem("agent-harness-app.sidebar.project");
    if (localStorage.getItem("agent-harness-app.sidebar.segment") === "projects") return project ? workspacePath({ kind: LayoutScopeKind.Project, id: project }) : PROJECTS_PATH;
  } catch { /* blocked storage has a working default */ }
  return CHATS_PATH;
}

/** Owns route resolution and every route -> layout / user layout -> route transition. */
export function createWorkspaceNavigation(client: AgentClient, queries: QueryClient, commit: (path: string, replace: boolean) => void) {
  let state: NavigationState = { phase: NavigationPhase.Resolving, requestId: 0, target: CHATS_PATH, previous: null };
  const listeners = new Set<() => void>();
  let serial = 0;
  let applying = false;
  let relocating = 0;
  let stopped = false;
  let resolution: AbortController | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const activeResult = <T,>(work: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
    const aborted = (): void => reject(signal.reason ?? new Error("Navigation cancelled"));
    if (signal.aborted) { aborted(); return; }
    signal.addEventListener("abort", aborted, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
  const emit = (event: Parameters<typeof navigationTransition>[1]): void => {
    const next = navigationTransition(state, event);
    if (next !== state) { state = next; listeners.forEach((listener) => listener()); }
  };
  const resolveSession = async (sessionId: string, refresh: boolean, signal: AbortSignal) => {
    // A session the client made and the host has not confirmed (the optimistic first message) is read from the caches `seedSession` filled: the host does not know it yet.
    const seeded = isPending(sessionId) ? { detail: queries.getQueryData<{ session: { title: string | null } }>(keys.sessions.get(sessionId)), root: queries.getQueryData<{ rootId: string; projectId: string | null }>(keys.sessions.root(sessionId)) } : null;
    if (seeded?.detail !== undefined && seeded.root !== undefined) {
      const scope: WorkspaceScope = seeded.root.projectId === null ? GLOBAL_WORKSPACE : { kind: LayoutScopeKind.Project, id: seeded.root.projectId };
      return { sessionId, title: seeded.detail.session.title ?? "Untitled session", rootId: seeded.root.rootId, scope };
    }
    const detail = await activeResult(queries.fetchQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    // the root walk starts from the session just read: it must not read it a second time
    const known = { sessions: { get: (params: { sessionId: string }) => (params.sessionId === sessionId ? Promise.resolve(detail) : client.sessions.get(params)), project: client.sessions.project } };
    const root = await activeResult(queries.fetchQuery({ ...rootScopeQuery(known, sessionId), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    const scope: WorkspaceScope = root.projectId === null ? GLOBAL_WORKSPACE : { kind: LayoutScopeKind.Project, id: root.projectId };
    if (scope.kind === LayoutScopeKind.Project) await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(scope.id), queryFn: () => client.projects.get({ projectId: scope.id }), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    return { sessionId, title: detail.session.title ?? "Untitled session", rootId: root.rootId, scope };
  };
  const accept = (requestId: number, target: string, route: ParsedWorkspaceRoute, rootId: string | null, mode: HistoryMode): void => {
    if (stopped || state.requestId !== requestId) return;
    commit(target, mode !== "push");
    emit({ kind: NavigationEventKind.Resolved, requestId, target, route, rootId });
    if (route.kind === WorkspaceRouteKind.Workspace || route.kind === WorkspaceRouteKind.New || route.kind === WorkspaceRouteKind.Projects) writePluginState("app", RESUME_KEY, target);
  };
  /**
   * A session address whose tab is already open needs no host answer: the tab is focused and the address and the sidebar row follow in the same step. The lookup that
   * follows only refreshes what the host knows (the title, the root); it never moves focus. Returns whether the fast path took the request.
   * Transitions: tab open -> Ready at once (this function); no tab, a placement, a grid or a refresh -> the full resolution in request().
   */
  const activateOpenTab = (requestId: number, target: string, route: ParsedWorkspaceRoute, mode: HistoryMode, signal: AbortSignal): boolean => {
    const sessionId = route.kind === WorkspaceRouteKind.LegacySession ? route.sessionId : route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session" ? route.selection.sessionId : null;
    const shown = displayedNavigation(state)?.route;
    const near = shown !== undefined && (shown.kind === WorkspaceRouteKind.Workspace || shown.kind === WorkspaceRouteKind.New) ? shown.scope : undefined;
    const scope = sessionId === null ? null : route.kind === WorkspaceRouteKind.Workspace ? route.scope : near ?? null;
    // a legacy address (a sidebar row) names no scope: the tab is looked for in the layout on screen only; a tab in another layout goes through the full resolution, which knows where the session belongs
    if (sessionId === null || scope === null || sessionPaneOf(getLayout(scope), sessionId) === undefined) return false;
    applying = true;
    try { updateLayout(scope, (doc) => activateSession(doc, sessionId).doc); } finally { applying = false; }
    const canonical = sessionPath(scope, sessionId);
    const cached = queries.getQueryData<{ rootId: string }>(keys.sessions.root(sessionId));
    accept(requestId, canonical, { kind: WorkspaceRouteKind.Workspace, scope, selection: { kind: "session", sessionId } }, cached?.rootId ?? null, target !== canonical && (mode !== "push" || route.kind !== WorkspaceRouteKind.LegacySession) ? "replace" : mode);
    void refreshOpenTab(requestId, sessionId, scope, signal);
    return true;
  };
  /** The background half of the fast path: the answers of the host change the title and the root, and (rarely) the scope the session belongs to. Never the focus of a tab the person chose since. */
  const refreshOpenTab = async (requestId: number, sessionId: string, scope: WorkspaceScope, signal: AbortSignal): Promise<void> => {
    const abort = new AbortController();
    const stop = (): void => abort.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => abort.abort(new Error("Workspace lookup timed out; retry to continue.")), 15_000);
    const current = (): boolean => !stopped && state.requestId === requestId && state.phase === NavigationPhase.Ready;
    try {
      const resolved = await resolveSession(sessionId, false, abort.signal);
      if (!current()) return;
      if (resolved.scope.kind === scope.kind && resolved.scope.id === scope.id) {
        updateLayout(scope, (doc) => { const id = sessionPaneOf(doc, sessionId); return id === undefined || doc.panes[id]?.title === resolved.title ? doc : updatePaneRef(doc, id, { title: resolved.title }); });
        const now = state;
        if (now.phase === NavigationPhase.Ready && now.rootId !== resolved.rootId) emit({ kind: NavigationEventKind.Resolved, requestId, target: now.target, route: now.route, rootId: resolved.rootId });
      } else if (sessionOfFocused(scope) === sessionId) {
        // the tab sits in a layout the session no longer belongs to: only now the full resolution moves it, and only while the person is still looking at it
        void request(sessionPath(resolved.scope, sessionId), "replace");
      }
    } catch (error) {
      if (!current()) return;
      const missing = isAgentError(error) && (error.code === AiErrorCode.ProjectNotFound || error.code === "session_not_found");
      // a session or project the host no longer knows is handled as a refresh handles it (its tabs close); any other failure leaves the tab on screen and is only logged
      if (missing) void request(state.target, "replace", true);
      else console.error(`[navigation] background lookup failed (session ${sessionId}): ${error instanceof Error ? error.message : String(error)}`);
    } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); }
  };
  const sessionOfFocused = (scope: WorkspaceScope): string | null => { const doc = getLayout(scope); return doc.active === null ? null : doc.panes[doc.active]?.sessionId ?? null; };
  /** The doc for a resolved session address. A refresh of an open tab only retitles it: the focus is the person's, a late answer never takes it back. */
  const keepFocus = (doc: LayoutDoc, sessionId: string, title: string, refresh: boolean): LayoutDoc => {
    const opened = activateSession(doc, sessionId, title);
    return refresh && opened.outcome !== SessionActivation.Opened ? (opened.doc.panes === doc.panes ? doc : { ...doc, panes: opened.doc.panes }) : opened.doc;
  };
  /**
   * The project of a new-session landing, resolved after the landing is on screen (it used to gate the commit with two round trips while the old page stayed frozen): the project is
   * read, a project that is gone sends the person to the project list, and the first time per project its orchestrator chat is ensured and opened as a tab (not selected).
   */
  const settleProject = async (scope: LayoutScope, requestId: number): Promise<void> => {
    const live = (): boolean => !stopped && state.requestId === requestId;
    try {
      await queries.fetchQuery({ queryKey: keys.projects.get(scope.id), queryFn: () => client.projects.get({ projectId: scope.id }), staleTime: 5_000, retry: false });
      if (!live() || getLayout(scope).projectSetup !== undefined) return;
      const setup = await client.projects.orchestrator.ensure({ projectId: scope.id });
      if (stopped) return;
      if (setup.created) await queries.invalidateQueries({ queryKey: keys.sessions.all });
      updateLayout(scope, (doc) => {
        if (doc.projectSetup !== undefined) return doc;
        const opened = openSessionPane(doc, setup.session.id, { mode: "open-or-activate", title: setup.session.title ?? "Untitled session" });
        const selected = doc.active === null ? opened : focusPane(opened, doc.active);
        return { ...selected, projectSetup: { sessionId: setup.session.id } };
      });
    } catch (error) {
      if (!live()) return;
      if (isAgentError(error) && error.code === AiErrorCode.ProjectNotFound) { void request(PROJECTS_PATH, "replace"); return; }
      console.error(`[navigation] project setup failed (project ${scope.id}): ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const request = async (target: string, mode: HistoryMode = "push", refresh = false, attempt = 0): Promise<void> => {
    const requestId = ++serial;
    clearTimeout(refreshTimer);
    // A refresh re-resolves the address the person is on: if they move on while it resolves (a hashchange is delivered after the write), its stale answer must not write the old address back.
    const hashNow = (): string => typeof window === "undefined" ? "" : window.location.hash;
    const hashAtStart = refresh ? hashNow() : null;
    const movedOn = (): boolean => hashAtStart !== null && hashNow() !== hashAtStart;
    if (stopped) return;
    const restoringBoot = target === "/";
    resolution?.abort();
    const requestResolution = new AbortController();
    resolution = requestResolution;
    const deadline = setTimeout(() => requestResolution.abort(new Error("Workspace lookup timed out; retry to continue.")), 15_000);
    if (target === "/") { target = resumePath(); mode = "replace"; }
    const previous = displayedNavigation(state);
    // A refresh with a view on screen is background work: it never replaces that view with an error.
    const background = refresh && displayedNavigation(state) !== null;
    // A refresh of the address on screen is a Refreshing phase: the view stays interactive. Any other request resolves a new target.
    const sameTarget = background && displayedNavigation(state)?.target === target;
    emit(sameTarget ? { kind: NavigationEventKind.Requested, requestId, target, refresh: true } : { kind: NavigationEventKind.Requested, requestId, target });
    let route = parseWorkspaceRoute(target);
    const requestParams = new URLSearchParams(target.split("?")[1] ?? "");
    const placement = requestParams.get("placement");
    const near = requestParams.get("near");
    let rootId: string | null = null;
    try {
      if (!refresh && placement === null && requestParams.get(GRID_PARAM) === null && requestParams.get("duplicate") === null && !requestParams.has("beside_session") && activateOpenTab(requestId, target, route, mode, requestResolution.signal)) return;
      if (route.kind === WorkspaceRouteKind.LegacyBoard) {
        const projectId = new URLSearchParams(target.split("?")[1] ?? "").get("project") ?? (previous !== null && (previous.route.kind === "workspace" || previous.route.kind === "new") && previous.route.scope.kind === LayoutScopeKind.Project ? previous.route.scope.id : null);
        target = projectId === null ? PROJECTS_PATH : isTaskBoardAvailable() ? panePath({ kind: LayoutScopeKind.Project, id: projectId }, projectTasksPaneId(projectId)) : workspacePath({ kind: LayoutScopeKind.Project, id: projectId });
        route = parseWorkspaceRoute(target); mode = "replace";
      }
      if (refresh && route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Project) {
        const projectId = route.scope.id;
        await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), staleTime: 0, retry: false }), requestResolution.signal);
      }
      const sessionId = route.kind === WorkspaceRouteKind.LegacySession ? route.sessionId : route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session" ? route.selection.sessionId : null;
      let sessionTitle: string | null = null;
      if (sessionId !== null) {
        const resolved = await resolveSession(sessionId, refresh, requestResolution.signal);
        sessionTitle = resolved.title;
        rootId = resolved.rootId;
        const scope = resolved.scope;
        const canonical = sessionPath(scope, sessionId);
        if (target !== canonical && (mode !== "push" || route.kind !== WorkspaceRouteKind.LegacySession)) mode = "replace";
        target = canonical;
        route = { kind: WorkspaceRouteKind.Workspace, scope, selection: { kind: "session", sessionId } };
      }
      // The new-session landing commits at once: its project is resolved in the background (`settleProject`), not on the click.
      if (route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Project) {
        const projectId = route.scope.id;
        await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), staleTime: refresh ? 0 : 5_000, retry: false }), requestResolution.signal);
      }
      // Setup is a command during route resolution, never a render effect. The saved
      // marker survives tab closure; obsolete requests cannot write any layout.
      const setupScope = route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Project ? route.scope : null;
      const setup = setupScope !== null && getLayout(setupScope).projectSetup === undefined
        ? await activeResult(client.projects.orchestrator.ensure({ projectId: setupScope.id }, { signal: requestResolution.signal }), requestResolution.signal)
        : null;
      const besideIds = requestParams.getAll("beside_session");
      if (besideIds.length > 64 || besideIds.some((id) => id.trim() === "")) throw new Error("Invalid session placement request");
      const beside = await Promise.all(besideIds.map((id) => resolveSession(id, refresh, requestResolution.signal)));
      if (setup?.created) await queries.invalidateQueries({ queryKey: keys.sessions.all });
      if (stopped || state.requestId !== requestId) return;
      if (setupScope !== null && setup !== null) {
        updateLayout(setupScope, (doc) => {
          if (doc.projectSetup !== undefined) return doc;
          const opened = openSessionPane(doc, setup.session.id, { mode: "open-or-activate", title: setup.session.title ?? "Untitled session" });
          const selected = doc.active === null ? opened : focusPane(opened, doc.active);
          return { ...selected, projectSetup: { sessionId: setup.session.id } };
        });
      }
      if (route.kind === WorkspaceRouteKind.New) {
        // "New session" is a tab of the dock (a draft chat pane), never a page that replaces it: the open tabs stay.
        const { scope } = route;
        applying = true;
        try { updateLayout(scope, openDraftPane); } finally { applying = false; }
        target = newSessionPath(scope);
      } else if (route.kind === WorkspaceRouteKind.Workspace) {
        if (route.selection.kind !== "session") {
          const doc = getLayout(route.scope);
          const paneId = route.selection.kind === "pane" && doc.panes[route.selection.paneId] !== undefined ? route.selection.paneId : doc.active ?? groupsOf(doc.dock).find((group) => group.active !== null)?.active ?? null;
          const restored = paneId === null ? undefined : doc.panes[paneId];
          if (restored?.kind === PaneKind.Chat && restored.sessionId !== undefined) {
            // A saved selection is a hint, so resolve its existence/membership like a direct session link.
            await request(sessionPath(route.scope, restored.sessionId), "replace", refresh);
            return;
          }
        }
        if (route.selection.kind === "session") {
          relocating += 1;
          try {
            await relocateSessionPanes(route.selection.sessionId, route.scope, () => !stopped && state.requestId === requestId);
            for (const extra of beside) await relocateSessionPanes(extra.sessionId, extra.scope, () => !stopped && state.requestId === requestId);
          } finally { relocating -= 1; }
          if (stopped || state.requestId !== requestId) return;
        }
        applying = true;
        try {
          const { scope, selection } = route;
          if (selection.kind === "session" && requestParams.get(GRID_PARAM) === "1") {
            // the sub-agents' split: one region beside the focused chat, laid out as a grid; open chats are focused, not opened again
            updateLayout(scope, (doc) => openGrid(doc, [{ sessionId: selection.sessionId, title: sessionTitle ?? "Untitled session" }, ...beside.map((extra) => ({ sessionId: extra.sessionId, title: extra.title }))]).doc);
          } else if (selection.kind === "session") {
            updateLayout(scope, (doc) => {
              if (placement === null || !Object.values(SessionPlacement).some((value) => value === placement) || (requestParams.get("duplicate") !== "1" && Object.values(doc.panes).some((ref) => ref.kind === PaneKind.Chat && ref.sessionId === selection.sessionId))) return keepFocus(doc, selection.sessionId, sessionTitle ?? "Untitled session", refresh);
              const targetDoc = near !== null && doc.panes[near] !== undefined ? focusPane(doc, near) : doc;
              const id = newChatPaneId(targetDoc, selection.sessionId);
              const ref = { kind: PaneKind.Chat, sessionId: selection.sessionId, title: sessionTitle ?? "Untitled session" };
              return placement === SessionPlacement.Tab ? openPane(targetDoc, id, ref) : splitActive(targetDoc, placement === SessionPlacement.Left || placement === SessionPlacement.Right ? Axis.Row : Axis.Column, id, ref);
            });
            for (const extra of beside) updateLayout(extra.scope, (doc) => openSessionPane(doc, extra.sessionId, { mode: "beside", title: extra.title }));
          } else {
            updateLayout(scope, (doc) => {
              const wanted = selection.kind === "pane" && doc.panes[selection.paneId] !== undefined ? selection.paneId : doc.active ?? groupsOf(doc.dock).find((group) => group.active !== null)?.active ?? null;
              return wanted === null ? doc : focusPane(doc, wanted);
            });
          }
          const selected = getLayout(scope);
          const canonical = selectionPath(selected);
          if (canonical !== target) mode = "replace";
          target = canonical;
          route = parseWorkspaceRoute(target);
        } finally { applying = false; }
      }
      if (movedOn()) return;
      accept(requestId, target, route, rootId, mode);
      if (route.kind === WorkspaceRouteKind.New && route.scope.kind === LayoutScopeKind.Project) void settleProject(route.scope, requestId);
    } catch (error) {
      if (stopped || state.requestId !== requestId) return;
      const missing = isAgentError(error) && (error.code === AiErrorCode.ProjectNotFound || error.code === "session_not_found");
      if (missing && restoringBoot) { void request(target.startsWith(PROJECTS_PATH) ? PROJECTS_PATH : CHATS_PATH, "replace"); return; }
      if (missing && refresh && previous !== null && (previous.route.kind === "workspace" || previous.route.kind === "new")) {
        const old = previous.route;
        if (old.scope.kind === LayoutScopeKind.Project) {
          try { await client.projects.get({ projectId: old.scope.id }); }
          catch (projectError) { if (isAgentError(projectError) && /_not_found$/.test(projectError.code)) { if (state.requestId === requestId) void request(PROJECTS_PATH, "replace"); return; } }
        }
        if (old.selection.kind === "session") {
          applying = true;
          try { const id = old.selection.sessionId; updateLayout(old.scope, (doc) => Object.entries(doc.panes).reduce((next, [paneId, ref]) => ref.kind === PaneKind.Chat && ref.sessionId === id ? closePane(next, paneId) : next, doc)); }
          finally { applying = false; }
          if (state.requestId === requestId) void request(workspacePath(old.scope), "replace");
          return;
        }
      }
      console.error(`[navigation] ${background ? "background refresh" : "route lookup"} failed (target ${target}, attempt ${attempt + 1}): ${error instanceof Error ? error.message : String(error)}`);
      if (background && !missing) {
        emit({ kind: NavigationEventKind.Stale, requestId });
        const pause = refreshTiming.retryMs[attempt];
        if (pause !== undefined) refreshTimer = setTimeout(() => { if (!stopped && state.phase === NavigationPhase.Ready) void request(state.target, "replace", true, attempt + 1); }, pause);
        return;
      }
      // Failed direct URLs remain addressable and retryable; never create a placeholder layout.
      commit(target, mode !== "push");
      emit(missing ? { kind: NavigationEventKind.Missing, requestId } : { kind: NavigationEventKind.Failed, requestId, error });
    } finally {
      clearTimeout(deadline);
    }
  };
  const stopLayouts = observeLayouts(() => {
    if (applying || relocating > 0) return;
    // The person is looking at the displayed view even while a lookup runs: a tab they focus then wins over the lookup (the lookup is cancelled, its late answer is dropped by its request id).
    const shown = displayedNavigation(state);
    if (shown === null || (shown.route.kind !== WorkspaceRouteKind.Workspace && shown.route.kind !== WorkspaceRouteKind.New)) return;
    const doc = getLayout(shown.route.scope);
    const target = selectionPath(doc);
    if (target === shown.target) return;
    if (state.phase !== NavigationPhase.Ready) {
      if (state.phase !== NavigationPhase.Resolving && state.phase !== NavigationPhase.Refreshing) return;
      const requestId = ++serial;
      resolution?.abort();
      emit({ kind: NavigationEventKind.Requested, requestId, target });
      accept(requestId, target, parseWorkspaceRoute(target), shown.rootId, "push");
      return;
    }
    const previousSelection = shown.route.selection;
    const closed = previousSelection.kind === "session" ? !Object.values(doc.panes).some((ref) => ref.kind === PaneKind.Chat && ref.sessionId === previousSelection.sessionId) : previousSelection.kind === "pane" && doc.panes[previousSelection.paneId] === undefined;
    // Same-owner synchronous focus/close; no bus round trip or async metadata lookup.
    accept(state.requestId, target, parseWorkspaceRoute(target), state.rootId, closed ? "replace" : "push");
  });
  // The route depends on these keys only; any other sessions/projects invalidation cannot change it.
  const dependsOn = (queryKey: readonly unknown[]): boolean => {
    if (state.phase !== NavigationPhase.Ready) return false;
    const route = state.route;
    if (route.kind !== WorkspaceRouteKind.Workspace && route.kind !== WorkspaceRouteKind.New) return false;
    const wanted: (readonly unknown[])[] = [];
    if (route.scope.kind === LayoutScopeKind.Project) wanted.push(keys.projects.get(route.scope.id));
    if (route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session") wanted.push(keys.sessions.get(route.selection.sessionId), keys.sessions.root(route.selection.sessionId));
    const id = JSON.stringify(queryKey);
    return wanted.some((key) => JSON.stringify(key) === id);
  };
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const stopQueries = queries.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate" || !dependsOn(event.query.queryKey)) return;
    // Trailing debounce. A lookup in flight already reads fresh data, so the timer skips while one runs and the next invalidation re-arms it.
    clearTimeout(debounce);
    debounce = setTimeout(() => { if (!stopped && state.phase === NavigationPhase.Ready) void request(state.target, "replace", true); }, refreshTiming.debounceMs);
  });
  return {
    snapshot: (): NavigationState => state,
    subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    request,
    retry: (): void => { void request(state.target, "replace", true); },
    stop: (): void => { stopped = true; clearTimeout(refreshTimer); clearTimeout(debounce); resolution?.abort(); stopLayouts(); stopQueries(); emit({ kind: NavigationEventKind.Stopped }); listeners.clear(); },
  };
}
