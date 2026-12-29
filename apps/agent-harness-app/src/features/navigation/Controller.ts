import { isAgentError } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { AgentClient } from "@agent-harness/client-sdk";
import type { QueryClient } from "@tanstack/react-query";
import { keys } from "../../client/Query";
import { clearPluginState, readPluginState, writePluginState } from "../../lib/PluginState";
import { notifyError } from "../../lib/Toast";
import { Axis, LayoutScopeKind, PaneKind } from "../layout/Constants";
import { ProjectSetupPhase, activateSession, closePane, focusPane, isDraftPane, newChatPaneId, openDraftPane, openPane, openSessionPane, sessionPaneOf, splitActive, updatePaneRef } from "../layout/Layout";
import { openGrid } from "../layout/SplitGrid";
import { isTaskBoardAvailable } from "../board/Available";
import { projectTasksPaneId } from "../layout/ProjectTasksIdentity";
import type { LayoutDoc, LayoutScope } from "../layout/Layout";
import { getLayout, observeLayouts, updateLayout } from "../layout/LayoutStore";
import { isPending } from "../chat/PendingSession";
import { sessionTabTitle } from "../sessions/Edit";
import { rootScopeQuery } from "../sessions/RootSession";
import { NavigationEventKind, NavigationPhase, displayedNavigation, navigationTransition } from "./State";
import type { NavigationState } from "./State";
import { CHATS_PATH, DRAFT_PANE_PARAM, GLOBAL_WORKSPACE, GRID_PARAM, PROJECTS_PATH, SessionPlacement, WorkspaceRouteKind, newSessionPath, panePath, parseWorkspaceRoute, sessionPath, workspaceLayoutScope, workspacePath } from "./Routes";
import type { ParsedWorkspaceRoute, WorkspaceScope } from "./Routes";

export const refreshTiming = { debounceMs: 1_500, retryMs: [1_000, 3_000] as readonly number[] };
/** A first-load lookup that fails asks the host if it is alive (`meta.health`). An answering host is busy: wait with backoff and retry quietly until `ceilingMs`. */
export const navigationWait = { probeMs: 5_000, backoffMs: [1_000, 2_000, 4_000, 8_000, 10_000] as readonly number[], ceilingMs: 300_000 };
const RESUME_KEY = "navigation.last_route";
const lastSessionKey = (projectId: string): string => `navigation.project_session.${projectId}`;
export type HistoryMode = "push" | "replace" | "observed";
export const selectionPath = (doc: LayoutDoc): string => {
  const ref = doc.active === null ? undefined : doc.panes[doc.active];
  if (doc.scope.sessionId !== undefined && doc.active !== null) {
    return doc.active === `chat:${doc.scope.sessionId}` && ref?.kind === PaneKind.Chat && ref.sessionId === doc.scope.sessionId
      ? sessionPath(doc.scope, doc.scope.sessionId)
      : panePath(doc.scope, doc.active);
  }
  if (isDraftPane(ref)) return newSessionPath(doc.scope, ref?.draftSessionType);
  return ref?.kind === PaneKind.Chat && ref.sessionId !== undefined ? sessionPath(doc.scope, ref.sessionId) : doc.active === null ? workspacePath(doc.scope) : panePath(doc.scope, doc.active);
};
export function resumePath(): string {
  const saved = readPluginState<unknown>("app", RESUME_KEY) ?? readPluginState<unknown>("app", "dock.last");
  if (typeof saved === "string" && saved.startsWith("/") && !saved.startsWith("//") && [WorkspaceRouteKind.Workspace, WorkspaceRouteKind.New, WorkspaceRouteKind.Projects, WorkspaceRouteKind.LegacySession].some((kind) => kind === parseWorkspaceRoute(saved).kind)) return saved;
  try {
    const project = localStorage.getItem("agent-harness-app.sidebar.project");
    if (localStorage.getItem("agent-harness-app.sidebar.segment") === "projects") return project ? workspacePath({ kind: LayoutScopeKind.Project, id: project }) : PROJECTS_PATH;
  } catch {  }
  return CHATS_PATH;
}

export function createWorkspaceNavigation(client: AgentClient, queries: QueryClient, commit: (path: string, replace: boolean) => void) {
  let state: NavigationState = { phase: NavigationPhase.Resolving, requestId: 0, target: CHATS_PATH, previous: null };
  const listeners = new Set<() => void>();
  let serial = 0;
  let applying = false;
  let displayedDoc: LayoutDoc | null = null;
  let stopped = false;
  let resolution: AbortController | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  let probe: AbortController | null = null;
  const hostAnswers = async (signal: AbortSignal): Promise<boolean> => {
    for (let probeTry = 0; probeTry < 2; probeTry += 1) {
      try { await activeResult(client.meta.health({}, { signal }), signal); return true; }
      catch { if (signal.aborted) return false; }
    }
    return false;
  };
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
    const seeded = isPending(sessionId) ? { detail: queries.getQueryData<{ session: { title: string | null } }>(keys.sessions.get(sessionId)), root: queries.getQueryData<{ rootId: string; projectId: string | null }>(keys.sessions.root(sessionId)) } : null;
    if (seeded?.detail !== undefined && seeded.root !== undefined) {
      const scope: WorkspaceScope = seeded.root.projectId === null ? GLOBAL_WORKSPACE : { kind: LayoutScopeKind.Project, id: seeded.root.projectId };
      return { sessionId, title: sessionTabTitle(seeded.detail.session), rootId: seeded.root.rootId, scope, closed: false };
    }
    const detail = await activeResult(queries.fetchQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    const known = { sessions: { get: (params: { sessionId: string }) => (params.sessionId === sessionId ? Promise.resolve(detail) : client.sessions.get(params)), project: client.sessions.project } };
    const root = await activeResult(queries.fetchQuery({ ...rootScopeQuery(known, sessionId), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    const scope: WorkspaceScope = root.projectId === null ? GLOBAL_WORKSPACE : { kind: LayoutScopeKind.Project, id: root.projectId };
    if (scope.kind === LayoutScopeKind.Project) await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(scope.id), queryFn: () => client.projects.get({ projectId: scope.id }), staleTime: refresh ? 0 : 5_000, retry: false }), signal);
    return { sessionId, title: sessionTabTitle(detail.session), rootId: root.rootId, scope, closed: detail.session.state === "closed" };
  };
  const accept = (requestId: number, target: string, route: ParsedWorkspaceRoute, rootId: string | null, mode: HistoryMode): void => {
    if (stopped || state.requestId !== requestId) return;
    displayedDoc = route.kind === WorkspaceRouteKind.Workspace || route.kind === WorkspaceRouteKind.New ? getLayout(workspaceLayoutScope(route)) : null;
    commit(target, mode !== "push");
    emit({ kind: NavigationEventKind.Resolved, requestId, target, route, rootId });
    if (route.kind === WorkspaceRouteKind.Workspace || route.kind === WorkspaceRouteKind.New || route.kind === WorkspaceRouteKind.Projects) writePluginState("app", RESUME_KEY, target);
    if (route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Project && route.selection.kind === "session") writePluginState("app", lastSessionKey(route.scope.id), route.selection.sessionId);
  };
  const selectSession = (doc: LayoutDoc, sessionId: string, title?: string, paneId?: string | null): LayoutDoc => {
    const anchor = sessionPaneOf(doc, sessionId);
    if (anchor === undefined || paneId === null || paneId === `chat:${sessionId}`) return activateSession(doc, sessionId, title).doc;
    const updated = title !== undefined && doc.panes[anchor]?.title !== title ? updatePaneRef(doc, anchor, { title }) : doc;
    const wanted = paneId !== undefined && updated.panes[paneId] !== undefined ? paneId : updated.active ?? anchor;
    return focusPane(updated, wanted);
  };
  const activateSavedSession = (requestId: number, route: ParsedWorkspaceRoute, mode: HistoryMode, signal: AbortSignal): boolean => {
    const shown = displayedNavigation(state)?.route;
    const sessionId = route.kind === WorkspaceRouteKind.LegacySession ? route.sessionId : route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session" ? route.selection.sessionId : null;
    const domain = route.kind === WorkspaceRouteKind.Workspace ? route.scope : shown?.kind === WorkspaceRouteKind.Workspace || shown?.kind === WorkspaceRouteKind.New ? shown.scope : null;
    if (sessionId === null || domain === null) return false;
    const scope = { ...domain, sessionId };
    if (sessionPaneOf(getLayout(scope), sessionId) === undefined) return false;
    const paneId = route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session" ? route.selection.paneId : undefined;
    applying = true;
    try { updateLayout(scope, (doc) => selectSession(doc, sessionId, undefined, paneId ?? (mode === "observed" ? null : undefined))); } finally { applying = false; }
    const canonical = selectionPath(getLayout(scope));
    const cached = queries.getQueryData<{ rootId: string }>(keys.sessions.root(sessionId));
    accept(requestId, canonical, parseWorkspaceRoute(canonical), cached?.rootId ?? null, mode);
    void refreshOpenTab(requestId, sessionId, domain, signal);
    return true;
  };
  const refreshOpenTab = async (requestId: number, sessionId: string, scope: WorkspaceScope, signal: AbortSignal): Promise<void> => {
    const abort = new AbortController();
    const stop = (): void => abort.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => abort.abort(new Error("Workspace lookup timed out; retry to continue.")), 15_000);
    const current = (): boolean => !stopped && state.requestId === requestId && state.phase === NavigationPhase.Ready;
    try {
      const resolved = await resolveSession(sessionId, false, abort.signal);
      if (!current()) return;
      if (scope.kind === LayoutScopeKind.Domain || (resolved.scope.kind === scope.kind && resolved.scope.id === scope.id)) {
        updateLayout({ ...scope, sessionId }, (doc) => { const id = sessionPaneOf(doc, sessionId); return id === undefined || doc.panes[id]?.title === resolved.title ? doc : updatePaneRef(doc, id, { title: resolved.title }); });
        const now = state;
        if (now.phase === NavigationPhase.Ready && now.rootId !== resolved.rootId) emit({ kind: NavigationEventKind.Resolved, requestId, target: now.target, route: now.route, rootId: resolved.rootId });
      } else {
        void request(sessionPath(resolved.scope, sessionId), "replace");
      }
    } catch (error) {
      if (!current()) return;
      const missing = isAgentError(error) && (error.code === AiErrorCode.ProjectNotFound || error.code === "session_not_found");
      if (missing) void request(state.target, "replace", true);
      else console.error(`[navigation] background lookup failed (session ${sessionId}): ${error instanceof Error ? error.message : String(error)}`);
    } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); }
  };
  const prepareProject = async (scope: WorkspaceScope, requestId: number, signal: AbortSignal): Promise<void> => {
    const current = (): boolean => !stopped && state.requestId === requestId && !signal.aborted;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    try {
      await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(scope.id), queryFn: () => client.projects.get({ projectId: scope.id }), staleTime: 5_000, retry: false }), deadline);
      if (!current() || getLayout(scope).projectSetup !== undefined) return;
      const setup = await activeResult(client.projects.orchestrator.ensure({ projectId: scope.id }, { signal: deadline }), deadline);
      if (!current()) return;
      if (setup.created) await queries.invalidateQueries({ queryKey: keys.sessions.all });
      if (!current()) return;
      updateLayout(scope, (doc) => doc.projectSetup !== undefined ? doc : {
        ...doc,
        projectSetup: { phase: ProjectSetupPhase.Prepared, sessionId: setup.session.id, title: setup.session.title ?? "Untitled session" },
      });
    } catch (error) {
      if (!current()) return;
      if (isAgentError(error) && error.code === AiErrorCode.ProjectNotFound) {
        void request(PROJECTS_PATH, "replace");
        return;
      }
      console.error(`[navigation] project setup failed (project ${scope.id}): ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const request = async (target: string, mode: HistoryMode = "push", refresh = false, attempt = 0, busy: { since: number; tries: number } | null = null): Promise<void> => {
    const requestId = ++serial;
    let requestedTarget = target;
    const requestedMode = mode;
    clearTimeout(refreshTimer);
    clearTimeout(waitTimer);
    probe?.abort();
    const hashNow = (): string => typeof window === "undefined" ? "" : window.location.hash;
    const hashAtStart = refresh ? hashNow() : null;
    const movedOn = (): boolean => hashAtStart !== null && hashNow() !== hashAtStart;
    if (stopped) return;
    const restoringBoot = target === "/";
    resolution?.abort();
    const requestResolution = new AbortController();
    resolution = requestResolution;
    // Coming from elsewhere, a bare project address opens the session last seen there.
    let restored: { readonly projectId: string; readonly address: string } | null = null;
    const asked = parseWorkspaceRoute(target);
    if (!refresh && displayedNavigation(state) !== null && asked.kind === WorkspaceRouteKind.Workspace && asked.scope.kind === LayoutScopeKind.Project && asked.selection.kind === "restore") {
      const from = displayedNavigation(state)?.route;
      const sameProject = (from?.kind === WorkspaceRouteKind.Workspace || from?.kind === WorkspaceRouteKind.New) && from.scope.id === asked.scope.id;
      const lastSession = sameProject ? null : readPluginState<unknown>("app", lastSessionKey(asked.scope.id));
      if (typeof lastSession === "string") {
        restored = { projectId: asked.scope.id, address: target };
        target = requestedTarget = sessionPath(asked.scope, lastSession);
      }
    }
    const forgetRestored = (stale: { readonly projectId: string; readonly address: string }): void => {
      clearPluginState("app", lastSessionKey(stale.projectId));
      void request(stale.address, mode);
    };
    const deadline = setTimeout(() => requestResolution.abort(new Error("Workspace lookup timed out; retry to continue.")), 15_000);
    if (target === "/") { target = resumePath(); mode = "replace"; }
    const previous = displayedNavigation(state);
    const background = refresh && displayedNavigation(state) !== null;
    const sameTarget = background && displayedNavigation(state)?.target === target;
    emit(sameTarget ? { kind: NavigationEventKind.Requested, requestId, target, refresh: true } : { kind: NavigationEventKind.Requested, requestId, target });
    let route = parseWorkspaceRoute(target);
    const requestParams = new URLSearchParams(target.split("?")[1] ?? "");
    const placement = Object.values(SessionPlacement).find((value) => value === requestParams.get("placement"));
    const extraIds = requestParams.getAll("beside_session");
    const priorRoute = previous?.route;
    if (route.kind === WorkspaceRouteKind.LegacySession && placement !== undefined && priorRoute?.kind === WorkspaceRouteKind.Workspace && priorRoute.selection.kind === "session") {
      extraIds.unshift(route.sessionId);
      route = priorRoute;
    }
    const fromDraft = requestParams.get(DRAFT_PANE_PARAM);
    const near = requestParams.get("near");
    let rootId: string | null = null;
    try {
      if (!refresh && restored === null && placement === undefined && extraIds.length === 0 && fromDraft === null && activateSavedSession(requestId, route, mode, requestResolution.signal)) return;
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
      const requestedPane = route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "session" ? route.selection.paneId : undefined;
      let sessionTitle: string | null = null;
      let membership: WorkspaceScope | null = null;
      if (sessionId !== null) {
        const resolved = await resolveSession(sessionId, refresh, requestResolution.signal);
        if (restored !== null && (resolved.closed || resolved.scope.id !== restored.projectId)) {
          if (!stopped && state.requestId === requestId) forgetRestored(restored);
          return;
        }
        sessionTitle = resolved.title;
        rootId = resolved.rootId;
        membership = resolved.scope;
        const scope = route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Domain ? route.scope : resolved.scope;
        const canonical = requestedPane === undefined ? sessionPath(scope, sessionId) : panePath({ ...scope, sessionId }, requestedPane);
        target = canonical;
        route = { kind: WorkspaceRouteKind.Workspace, scope, selection: { kind: "session", sessionId, ...(requestedPane === undefined || refresh ? {} : { paneId: requestedPane }) } };
      }
      if (route.kind === WorkspaceRouteKind.Workspace && route.scope.kind === LayoutScopeKind.Project) {
        const projectId = route.scope.id;
        await activeResult(queries.fetchQuery({ queryKey: keys.projects.get(projectId), queryFn: () => client.projects.get({ projectId }), staleTime: refresh ? 0 : 5_000, retry: false }), requestResolution.signal);
      }
      const setupScope = route.kind === WorkspaceRouteKind.Workspace && route.selection.kind !== "session" && route.scope.kind === LayoutScopeKind.Project ? route.scope : null;
      const setup = setupScope !== null && getLayout(setupScope).projectSetup === undefined
        ? await activeResult(client.projects.orchestrator.ensure({ projectId: setupScope.id }, { signal: requestResolution.signal }), requestResolution.signal)
        : null;
      if (extraIds.length > 64 || extraIds.some((id) => id.trim() === "")) throw new Error("Invalid session placement request");
      const placed = await Promise.allSettled([...new Set(extraIds)].map((id) => resolveSession(id, refresh, requestResolution.signal)));
      if (setup?.created) await queries.invalidateQueries({ queryKey: keys.sessions.all });
      if (stopped || state.requestId !== requestId || movedOn()) return;
      const failed = placed.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") notifyError(failed.reason);
      const beside = placed.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      if (setupScope !== null) {
        updateLayout(setupScope, (doc) => {
          const prepared = doc.projectSetup;
          const lead = prepared?.phase === ProjectSetupPhase.Prepared
            ? { id: prepared.sessionId, title: prepared.title }
            : prepared === undefined ? setup?.session : undefined;
          if (lead === undefined) return doc;
          const opened = openSessionPane(doc, lead.id, { mode: "open-or-activate", title: lead.title ?? "Untitled session" });
          const selected = doc.active === null ? opened : focusPane(opened, doc.active);
          return { ...selected, projectSetup: { sessionId: lead.id } };
        });
      }
      if (route.kind === WorkspaceRouteKind.Workspace && route.selection.kind === "pane") {
        const ref = getLayout(route.scope).panes[route.selection.paneId];
        if (ref?.kind === PaneKind.Chat && ref.sessionId !== undefined) {
          await request(sessionPath(route.scope, ref.sessionId), mode, refresh);
          return;
        }
      }
      if (route.kind === WorkspaceRouteKind.New) {
        const { scope, sessionType } = route;
        applying = true;
        try { updateLayout(scope, (doc) => openDraftPane(doc, sessionType)); } finally { applying = false; }
        target = newSessionPath(scope, sessionType);
      } else if (route.kind === WorkspaceRouteKind.Workspace) {
        applying = true;
        try {
          const { selection } = route;
          const scope = workspaceLayoutScope(route);
          if (selection.kind === "session") {
            if (fromDraft !== null && priorRoute?.kind === WorkspaceRouteKind.New) {
              updateLayout(priorRoute.scope, (doc) => isDraftPane(doc.panes[fromDraft]) ? closePane(doc, fromDraft) : doc);
            }
            const extras = beside.filter((extra) => extra.scope.kind === membership?.kind && extra.scope.id === membership.id && extra.sessionId !== selection.sessionId);
            updateLayout(scope, (doc) => {
              const pane = selection.paneId ?? (mode === "observed" && !refresh ? null : undefined);
              const selected = selectSession(doc, selection.sessionId, sessionTitle ?? undefined, pane);
              if (extras.length === 0) return selected;
              if (requestParams.get(GRID_PARAM) === "1") {
                return openGrid(selected, extras).doc;
              }
              return extras.reduce((next, extra) => {
                if (placement === undefined || placement === SessionPlacement.Tab || sessionPaneOf(next, extra.sessionId) !== undefined) {
                  return openSessionPane(next, extra.sessionId, { mode: "open-or-activate", title: extra.title });
                }
                const targetDoc = near !== null && next.panes[near] !== undefined ? focusPane(next, near) : next;
                const id = newChatPaneId(targetDoc, extra.sessionId);
                const ref = { kind: PaneKind.Chat, sessionId: extra.sessionId, title: extra.title };
                return splitActive(targetDoc, placement === SessionPlacement.Left || placement === SessionPlacement.Right ? Axis.Row : Axis.Column, id, ref);
              }, selected);
            });
            target = selectionPath(getLayout(scope));
            route = parseWorkspaceRoute(target);
          } else {
            const wanted = selection.kind === "pane" ? selection.paneId : route.scope.kind === LayoutScopeKind.Project ? projectTasksPaneId(route.scope.id) : null;
            if (wanted !== null) updateLayout(scope, (doc) => focusPane(doc, wanted));
            target = wanted !== null && getLayout(scope).panes[wanted] !== undefined ? panePath(scope, wanted) : workspacePath(scope);
            route = parseWorkspaceRoute(target);
          }
        } finally { applying = false; }
      }
      if (movedOn()) return;
      accept(requestId, target, route, rootId, mode);
      if (route.kind === WorkspaceRouteKind.New && route.scope.kind === LayoutScopeKind.Project) void prepareProject(route.scope, requestId, requestResolution.signal);
    } catch (error) {
      if (stopped || state.requestId !== requestId) return;
      const missing = isAgentError(error) && (error.code === AiErrorCode.ProjectNotFound || error.code === "session_not_found");
      if (missing && restored !== null) { forgetRestored(restored); return; }
      if (missing && restoringBoot) { void request(target.startsWith(PROJECTS_PATH) ? PROJECTS_PATH : CHATS_PATH, "replace"); return; }
      if (missing && refresh && previous !== null && (previous.route.kind === "workspace" || previous.route.kind === "new")) {
        const old = previous.route;
        if (old.scope.kind === LayoutScopeKind.Project) {
          try { await client.projects.get({ projectId: old.scope.id }); }
          catch (projectError) { if (isAgentError(projectError) && /_not_found$/.test(projectError.code)) { if (state.requestId === requestId) void request(PROJECTS_PATH, "replace"); return; } }
        }
        if (old.selection.kind === "session") {
          applying = true;
          try { const id = old.selection.sessionId; updateLayout(workspaceLayoutScope(old), (doc) => Object.entries(doc.panes).reduce((next, [paneId, ref]) => ref.kind === PaneKind.Chat && ref.sessionId === id ? closePane(next, paneId) : next, doc)); }
          finally { applying = false; }
          if (state.requestId === requestId) void request(workspacePath(old.scope), "replace");
          return;
        }
      }
      if (!background && !missing) {
        const since = busy?.since ?? Date.now();
        if (Date.now() - since < navigationWait.ceilingMs) {
          const own = new AbortController();
          probe = own;
          const timeout = setTimeout(() => own.abort(new Error("Host health probe timed out")), navigationWait.probeMs);
          const alive = await hostAnswers(own.signal);
          clearTimeout(timeout);
          if (stopped || state.requestId !== requestId) return;
          if (alive) {
            const tries = (busy?.tries ?? 0) + 1;
            const pause = navigationWait.backoffMs[Math.min(tries - 1, navigationWait.backoffMs.length - 1)] ?? 10_000;
            waitTimer = setTimeout(() => { if (!stopped && state.requestId === requestId) void request(requestedTarget, requestedMode, refresh, attempt, { since, tries }); }, pause);
            return;
          }
        }
      }
      console.error(`[navigation] ${background ? "background refresh" : "route lookup"} failed (target ${target}, attempt ${attempt + 1}): ${error instanceof Error ? error.message : String(error)}`);
      if (background && !missing) {
        emit({ kind: NavigationEventKind.Stale, requestId });
        const pause = refreshTiming.retryMs[attempt];
        if (pause !== undefined) refreshTimer = setTimeout(() => { if (!stopped && state.phase === NavigationPhase.Ready) void request(state.target, "replace", true, attempt + 1); }, pause);
        return;
      }
      commit(target, mode !== "push");
      emit(missing ? { kind: NavigationEventKind.Missing, requestId } : { kind: NavigationEventKind.Failed, requestId, error });
    } finally {
      clearTimeout(deadline);
    }
  };
  const stopLayouts = observeLayouts(() => {
    if (applying || state.phase === NavigationPhase.Resolving) return;
    const shown = displayedNavigation(state);
    if (shown === null || (shown.route.kind !== WorkspaceRouteKind.Workspace && shown.route.kind !== WorkspaceRouteKind.New)) return;
    const doc = getLayout(workspaceLayoutScope(shown.route));
    if (doc === displayedDoc) return;
    displayedDoc = doc;
    const target = selectionPath(doc);
    if (target === shown.target) return;
    const nextRoute = parseWorkspaceRoute(target);
    if (state.phase !== NavigationPhase.Ready) {
      if (state.phase !== NavigationPhase.Refreshing) return;
      const requestId = ++serial;
      resolution?.abort();
      emit({ kind: NavigationEventKind.Requested, requestId, target });
      accept(requestId, target, nextRoute, shown.rootId, "push");
      return;
    }
    if (doc.scope.sessionId === undefined && nextRoute.kind === WorkspaceRouteKind.Workspace && nextRoute.selection.kind === "session") {
      void request(target);
      return;
    }
    const previousSelection = shown.route.selection;
    const previousPane = previousSelection.kind === "session"
      ? previousSelection.paneId ?? sessionPaneOf(doc, previousSelection.sessionId)
      : previousSelection.kind === "pane" ? previousSelection.paneId : undefined;
    const closed = previousPane !== undefined ? doc.panes[previousPane] === undefined : previousSelection.kind === "session";
    accept(state.requestId, target, nextRoute, nextRoute.kind === WorkspaceRouteKind.Workspace && nextRoute.selection.kind === "session" ? state.rootId : null, closed ? "replace" : "push");
  });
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
    clearTimeout(debounce);
    debounce = setTimeout(() => { if (!stopped && state.phase === NavigationPhase.Ready) void request(state.target, "replace", true); }, refreshTiming.debounceMs);
  });
  return {
    snapshot: (): NavigationState => state,
    subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    request,
    retry: (): void => { void request(state.target, "replace", true); },
    stop: (): void => { stopped = true; clearTimeout(refreshTimer); clearTimeout(waitTimer); probe?.abort(); clearTimeout(debounce); resolution?.abort(); stopLayouts(); stopQueries(); emit({ kind: NavigationEventKind.Stopped }); listeners.clear(); },
  };
}
