import { useQuery } from "@tanstack/react-query";
import { KanbanIcon } from "lucide-react";
import type { DockviewApi, IDockviewHeaderActionsProps } from "dockview-react";
import type { ReactNode } from "react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { TabPreview } from "./TabPreview";
import { MainSidebarToggle } from "@/layout/MainSidebarToggle";
import { RightSidebarToggleOverlay } from "../surfaces/RightSidebarToggle";
import { cn } from "cn";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { ErrorBoundary } from "../../lib/ErrorBoundary";
import { probeRender } from "../../lib/RenderProbe";
import { navigate } from "../../router/Router";
import { ChatView } from "../../screens/chat/ChatScreen";
import { usePaneEntries, usePaneReplacements } from "../../slots/Entries";
import { EntryPlaceholder } from "../../slots/Placeholder";
import { SlotEntry } from "../../slots/Slot";
import type { Contribution, PaneSlotContext } from "../../slots/Slots";
import { UiSlot } from "../../slots/Slots";
import { useWaiting } from "../approvals/Approvals";
import { AttentionState } from "../attention/Attention";
import { StateDot } from "../attention/StateDot";
import { setJumpScope } from "../attention/useAttention";
import { ISSUE_STATE } from "../board/Board";
import { TasksForChat } from "../board/DelegateTasksView";
import { useIssues } from "../board/useBoard";
import { normalizeAddress, reasonText } from "../browser/Address";
import { BrowserSurface } from "../browser/BrowserSurface";
import { BrowserRuntimeProvider,useBrowserRuntime } from "../browser/BrowserRuntime";
import { webAddress } from "../browser/WebAddress";
import { TurnDiffPane } from "../changes/TurnDiffPane";
import { ChangesPane } from "../changes/ChangesPane";
import { useSessionWatch } from "../chat/useSessionWatch";
import { sessionDropPath } from "../navigation/Routes";
import { useWorkspaceNavigation } from "../navigation/WorkspaceNavigation";
import { sessionName } from "../sessions/Edit";
import { useFlag } from "../settings/Flags";
import { useTerminalsAvailable } from "../terminal/Available";
import { FilePane } from "../files/FilePane";
import { TerminalPane } from "../terminal/TerminalPane";
import { useCloseRemovedTerminals } from "../terminal/useCloseRemoved";
import { Axis, LayoutScopeKind, PaneKind, layoutKey } from "./Constants";
import { PanelGeometry,useDockPanelGeometry } from "./PaneGeometry";
import { DockHost } from "./DockHost";
import { DockPlusMenu, DockPlusSlot } from "./DockPlusMenu";
import { rendererOf, sameArrangement, sizesKey, toDockview } from "./DockviewAdapter";
import type { ExternalDrop } from "./DockviewView";
import { setFocusedPane } from "./FocusedPane";
import type { DockTree, LayoutDoc, LayoutScope, PaneId } from "./Layout";
import { chatPanesToSuspend, closePane, closeTab, focusPane, groupOfPane, groupsOf, isDraftPane, mergeLibraryLayout, setPaneUrl, updatePaneRef,newBrowserPaneId,openPane } from "./Layout";
// The new-session landing, in the draft chat pane (the "New session" tab): loaded when the first draft opens.
const NewSessionScreen = lazy(() => import("../../screens/sessions/NewSessionScreen").then((module) => ({ default: module.NewSessionScreen })));
import { updateLayout, useLayout } from "./LayoutStore";
import type { PaneContextValue } from "./PaneContext";
import { PaneContext, paneIsReadOnly as paneIsReadOnlyOf } from "./PaneContext";
import { placePluginPane } from "./Placement";
import { isProjectTasksPane } from "./ProjectTasksIdentity";
import { projectVisibleTasks } from "./ProjectTasks";
import { useTaskBoardAvailable } from "../board/Available";
import { setDockController, useDockKeys } from "./useDockKeys";

// Projection of an explicitly validated workspace scope. Navigation owns address and selection; this adapter draws the document and reports user changes.
// Each chat retains its session feed, draft and read-only ownership while other tabs have focus.


/** The pane kinds this build can draw: chats, Tasks, Browser and Changes always, terminals only when the host advertises them (`meta.info`, `features.terminals`), plugin panes only when a plugin offers an `app.pane` entry. */
export const paneKindsAvailable = (host: { readonly terminals: boolean; readonly pluginPanes?: boolean; readonly tasks?: boolean } = { terminals: false }): readonly PaneKind[] => [
  PaneKind.Chat,
  ...(host.tasks === false ? [] : [PaneKind.Tasks]),
  PaneKind.Browser,
  PaneKind.Changes,
  PaneKind.File,
  ...(host.terminals ? [PaneKind.Terminal] : []),
  ...(host.pluginPanes === true ? [PaneKind.Plugin] : []),
];


// ---- doc -> library

/** Where a new panel goes in the library: into the group of a pane that is already there, else next to the nearest group that is. */
function placementOf(api: DockviewApi, doc: LayoutDoc, id: PaneId): { referencePanel: string; direction: "within" | "left" | "right" | "above" | "below"; index?: number } | undefined {
  const inLibrary = (ids: readonly PaneId[]): PaneId | undefined => ids.find((one) => one !== id && api.getPanel(one) !== undefined);
  const visit = (tree: DockTree): ReturnType<typeof placementOf> | null => {
    if (tree.type === "group") {
      return null;
    }
    const at = tree.children.findIndex((child) => groupsOf(child).some((group) => group.tabs.includes(id)));
    if (at < 0) {
      return null;
    }
    const inner = visit(tree.children[at]!);
    if (inner !== null) {
      return inner;
    }
    const own = tree.children[at]!;
    const sibling = own.type === "group" ? inLibrary(own.tabs) : undefined;
    if (sibling !== undefined) {
      return { referencePanel: sibling, direction: "within", index: own.type === "group" ? own.tabs.indexOf(id) : 0 };
    }
    for (const offset of [-1, 1]) {
      const near = tree.children[at + offset];
      const reference = near === undefined ? undefined : inLibrary(groupsOf(near).flatMap((group) => group.tabs));
      if (reference !== undefined) {
        const row = tree.direction === Axis.Row;
        return { referencePanel: reference, direction: offset < 0 ? (row ? "right" : "below") : row ? "left" : "above" };
      }
    }
    return null;
  };
  const own = doc.dock.type === "group" ? inLibrary(doc.dock.tabs) : undefined;
  return own !== undefined ? { referencePanel: own, direction: "within", index: Math.max(0, groupOfPane(doc, id)?.tabs.indexOf(id) ?? 0) } : (visit(doc.dock) ?? undefined);
}

/**
 * Make the library show `doc`: panels added and removed in place (so a chat keeps its draft), the whole layout reloaded only when its arrangement still differs (the splits, directions
 * and tabs; the sizes too when `sizesChanged`: a preset, equalise or a keyboard resize changed them, while a focus change must not reload on a size the library clamped).
 */
export function syncDock(api: DockviewApi, doc: LayoutDoc, sizesChanged = false): void {
  for (const panel of [...api.panels]) {
    if (doc.panes[panel.id] === undefined) {
      api.removePanel(panel);
    }
  }
  for (const [id, ref] of Object.entries(doc.panes)) {
    if (api.getPanel(id) === undefined) {
      const position = placementOf(api, doc, id);
      // a panel the doc does not make its group's active one (a Tasks tab added before the chat, a restored layout) must not take the tab over: the library activates a new panel unless told not to
      const inactive = groupOfPane(doc, id)?.active !== id && doc.active !== id;
      api.addPanel({ id, component: ref.kind, title: ref.title ?? "", renderer: rendererOf(ref.kind), params: { paneId: id, kind: ref.kind }, ...(inactive ? { inactive: true } : {}), ...(position === undefined ? {} : { position }) });
    }
  }
  if (!sameArrangement(api.toJSON(), doc, sizesChanged)) {
    api.fromJSON(toDockview(doc) as never);
  }
  if (doc.active !== null) {
    const panel = api.getPanel(doc.active);
    if (api.hasMaximizedGroup() && api.activePanel?.group.id !== panel?.group.id) api.exitMaximizedGroup();
    // the library may disagree with the doc in the shown tab of the group as well as in the focused panel: either one is repaired (the library then also scrolls a tab of the overflow list into view)
    if (api.activePanel?.id !== doc.active || panel?.group?.activePanel?.id !== doc.active) panel?.api.setActive();
  }
}

// ---- panes

/** A chat pane that is not drawn (a hidden one past the cap): a placeholder that keeps the session feed open, so it resumes without a gap. */
function SuspendedChat({ sessionId }: { sessionId: string }) {
  const client = useClient();
  useSessionWatch(client, sessionId, noop);
  return <p className="p-4 text-sm text-muted-foreground">Paused to save memory. It resumes when you open it.</p>;
}

const noop = (): void => undefined;

/**
 * A plugin pane that replaces the built-in of this pane's kind (`replaces`). The layout keeps the kind and the pane's state (session, terminal id, address): only the
 * component is the plugin's. It is drawn inside the pane's own context, so it gets the session and the scope the built-in has, and a chat pane's feed stays open
 * (the plugin's draw does not pause its stream). When it throws, the built-in is drawn instead (the crash is counted: three turn the plugin off).
 */
function ReplacedPane({ entry, ctx, builtin, sessionId }: { entry: Contribution<typeof UiSlot.AppPane>; ctx: PaneSlotContext; builtin: ReactNode; sessionId: string | null }) {
  return (
    <ErrorBoundary
      key={entry.id}
      label={`UI slot entry "${entry.id}" failed while rendering`}
      fallback={(error) => (
        <>
          <EntryPlaceholder id={entry.id} reason={error.message} crashed />
          {builtin}
        </>
      )}
    >
      {sessionId === null ? null : <KeepFeed sessionId={sessionId} />}
      <div data-pane-replaced={entry.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {entry.render(ctx, { index: 0, count: 1 })}
      </div>
    </ErrorBoundary>
  );
}

/** Keeps the feed of a session open while a plugin draws its pane (so the built-in resumes without a gap). Draws nothing. */
function KeepFeed({ sessionId }: { sessionId: string }) {
  const client = useClient();
  useSessionWatch(client, sessionId, noop);
  return null;
}

/** The chat in front of the Tasks pane: the active chat pane, else the first one; null when the layout has none. */
function chatSessionOf(doc: LayoutDoc): string | null {
  const chats = Object.entries(doc.panes).filter(([, pane]) => pane.kind === PaneKind.Chat && pane.sessionId !== undefined);
  const chosen = chats.find(([id]) => id === doc.active) ?? chats[0];
  return chosen?.[1].sessionId ?? null;
}

/** Project Tasks is independent of every session and cannot appear outside a validated project. */
function TasksBody({ paneId, projectId, chatSessionId, titleOf }: { paneId: PaneId; projectId: string; chatSessionId: string | null; titleOf: (paneId: PaneId, title: string) => void }) {
  const issues = useIssues({ kind: "project", projectId });
  const open = (issues.data ?? []).filter((issue) => issue.state !== ISSUE_STATE.Closed).length;
  useEffect(() => titleOf(paneId, open > 0 ? `Tasks (${open})` : "Tasks"), [paneId, open, titleOf]);
  return <TasksForChat projectId={projectId} chatSessionId={chatSessionId} />;
}

/** The pane of a plugin entry that is not there (uninstalled, disabled, turned off, or a contract too new): the layout keeps it, this stands in. */
export function MissingPluginPane({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  return (
    <div role="status" data-plugin-pane-missing={entryId} className="flex flex-col items-start gap-2 p-4 text-sm text-muted-foreground">
      <p>The plugin pane {entryId} is not available</p>
      <Button type="button" variant="outline" size="sm" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}

function Pane({ paneId, scope, titleOf }: { paneId: PaneId; scope: LayoutScope; titleOf: (paneId: PaneId, title: string) => void }) {
  probeRender(`pane:${paneId}`);
  const { doc } = useLayout(scope);
  const browserRuntime=useBrowserRuntime();
  const geometry=useDockPanelGeometry();
  const waiting = useWaiting();
  const ref = doc.panes[paneId];
  const sessionId = ref?.sessionId ?? null;
  const focused = doc.active === paneId;
  const hidden = groupsOf(doc.dock).flatMap((group) => group.tabs.filter((id) => id !== group.active));
  const suspended = chatPanesToSuspend(doc, hidden).includes(paneId);
  const readOnly = useMemo(() => paneIsReadOnlyOf(doc, paneId), [doc, paneId]);
  // Browser-only native addresses never widen protocol LocalUrl/candidate previews.
  const pluginEntries = usePaneEntries();
  const [refusal, setRefusal] = useState<string | null>(null);
  const actions = useMemo<PaneContextValue["actions"]>(
    () => ({
      close: () => updateLayout(scope, (current) => closePane(current, paneId)),
      setTitle: (text) => updateLayout(scope, (current) => updatePaneRef(current, paneId, { title: text })),
      openPlugin: (entryId, placement) => {
        const entry = pluginEntries.find((one) => one.id === entryId && one.replaces === undefined);
        if (entry !== undefined) {
          updateLayout(scope, (current) => placePluginPane(current, entryId, placement, entry.label ?? entry.id, paneId));
        }
      },
      setUrl: (url) => {
        if(ref?.kind===PaneKind.Browser&&browserRuntime.kind==="native"){
          try{const address=webAddress(url);setRefusal(null);updateLayout(scope,current=>setPaneUrl(current,paneId,address));}catch(error){setRefusal(String(error));}return;
        }
        const result = normalizeAddress(url);
        setRefusal(result.ok ? null : reasonText(result.reason));
        if (result.ok) {
          updateLayout(scope, (current) => setPaneUrl(current, paneId, result.url));
        }
      },
    }),
    [scope, paneId, pluginEntries,ref?.kind,browserRuntime.kind],
  );
  const paneRef = useMemo<PaneContextValue["ref"]>(() => (ref === undefined ? null : { kind: ref.kind, terminalId: ref.terminalId ?? null, url: ref.url ?? null }), [ref?.kind, ref?.terminalId, ref?.url]);
  const projectId = scope.kind === LayoutScopeKind.Project ? scope.id : null;
  const activeSessionId = chatSessionOf(doc);
  const value = useMemo<PaneContextValue>(
    () => ({ paneId, sessionId, projectId, activeSessionId, ref: paneRef, focused, readOnly, actions }),
    [paneId, sessionId, projectId, activeSessionId, paneRef, focused, readOnly, actions],
  );
  const replacements = usePaneReplacements();
  const pluginEntry = ref?.kind === PaneKind.Plugin ? pluginEntries.find((entry) => entry.id === ref.pluginEntry) : undefined;
  const pluginTitle = ref?.kind === PaneKind.Plugin ? (ref.title ?? pluginEntry?.label ?? null) : null;
  useEffect(() => {
    if (pluginTitle !== null && pluginTitle !== "") {
      titleOf(paneId, pluginTitle);
    }
  }, [paneId, pluginTitle, titleOf]);
  // an approval or a question of the session waits for a person who is looking elsewhere (Needs you counts every session: `approvals.waiting` is not scoped to a pane)
  const attention = !focused && sessionId !== null && (waiting.data ?? []).some((item) => item.sessionId === sessionId);
  const waitingHere = sessionId !== null && (waiting.data ?? []).some((item) => item.sessionId === sessionId);
  const client = useClient();
  const session = useQuery({ queryKey: keys.sessions.get(sessionId ?? ""), queryFn: () => client.sessions.get({ sessionId: sessionId as string }), enabled: sessionId !== null, retry: false });
  const title = ref?.kind === PaneKind.Chat && session.data !== undefined ? sessionName(session.data.session.title) : null;
  useEffect(() => {
    if (title !== null && title !== "") {
      titleOf(paneId, title);
    }
  }, [paneId, title, titleOf]);
  const onNavigate = useCallback((url: string): void => updateLayout(scope, (current) => setPaneUrl(current, paneId, url)), [scope, paneId]);
  const terminals = useTerminalsAvailable();
  const focus = (): void => updateLayout(scope, (current) => (current.active === paneId ? current : focusPane(current, paneId)));
  let body: ReactNode = null;
  if (isDraftPane(ref)) {
    body = <Suspense fallback={null}><NewSessionScreen /></Suspense>;
  } else if (ref?.kind === PaneKind.Chat && sessionId !== null) {
    body = suspended ? (
      <SuspendedChat sessionId={sessionId} />
    ) : (
      <>
        <div className="flex min-h-0 min-w-0 flex-1">
          <ChatView key={sessionId} sessionId={sessionId} visible={geometry.visible} />
        </div>
      </>
    );
  } else if (ref?.kind === PaneKind.Tasks && scope.kind === LayoutScopeKind.Project && isProjectTasksPane(doc, paneId)) {
    body = <TasksBody paneId={paneId} projectId={scope.id} chatSessionId={chatSessionOf(doc)} titleOf={titleOf} />;
  } else if (ref?.kind === PaneKind.Browser) {
    body = <BrowserSurface scopeKey={layoutKey(scope.kind,scope.id)} paneId={paneId} url={ref.url} focused={focused} visible={geometry.visible} layoutRevision={geometry.revision} onNavigate={onNavigate} onTitle={title=>titleOf(paneId,title)} onFocus={focus} onClose={()=>actions?.close()} onNewTab={url=>updateLayout(scope,current=>current.panes[paneId]?.kind!==PaneKind.Browser?current:openPane(focusPane(current,paneId),newBrowserPaneId(current),{kind:PaneKind.Browser,url,title:"Browser"}))}/>;
  } else if (ref?.kind === PaneKind.Changes) {
    body = <ChangesPane sessionId={sessionId} />;
  } else if (ref?.kind === PaneKind.File) {
    body = ref.turnId !== undefined && ref.sessionId !== undefined && ref.path !== undefined ? <TurnDiffPane key={`${ref.sessionId}:${ref.turnId}:${ref.path}`} sessionId={ref.sessionId} turnId={ref.turnId} path={ref.path} /> : ref.projectId === undefined || ref.path === undefined ? null : <FilePane projectId={ref.projectId} path={ref.path} {...(ref.sessionId === undefined ? {} : { sessionId: ref.sessionId })} />;
  } else if (ref?.kind === PaneKind.Terminal) {
    body = terminals ? <TerminalPane paneId={paneId} scope={scope} terminal={ref} /> : <p className="p-4 text-sm text-muted-foreground">This host does not run terminals.</p>;
  }
  const replacement = ref === undefined || ref.kind === PaneKind.Plugin ? undefined : replacements.winners.get(ref.kind);
  if (replacement !== undefined && body !== null && !suspended) {
    body = <ReplacedPane entry={replacement} ctx={{ paneId }} builtin={body} sessionId={ref?.kind === PaneKind.Chat ? sessionId : null} />;
  }
  if (ref?.kind === PaneKind.Plugin) {
    body =
      pluginEntry === undefined ? (
        <MissingPluginPane entryId={ref.pluginEntry ?? ""} onClose={() => actions?.close()} />
      ) : (
        <SlotEntry key={pluginEntry.id} entry={pluginEntry} ctx={{ paneId }} position={{ index: 0, count: 1 }} />
      );
  }
  return (
    <PaneContext.Provider value={value}>
      <div
        data-pane-id={paneId}
        data-pane-session={sessionId ?? undefined}
        data-focused={focused ? "true" : "false"}
        data-attention={attention ? "true" : "false"}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
        className={cn("@container/pane relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden", attention && "ring-2 ring-inset ring-amber-500/70")}
      >
        {waitingHere ? <StateDot state={AttentionState.NeedsYou} className="absolute right-2 top-2 z-10" /> : null}
        {refusal === null || replacement === undefined ? null : (
          <p role="alert" className="flex items-center gap-2 border-b px-2 py-1 text-xs text-destructive">
            {refusal}
          </p>
        )}
        {body}
      </div>
    </PaneContext.Provider>
  );
}

// ---- the host

export function PaneHost({ scope }: { scope: LayoutScope }) {
  const scopeKey=layoutKey(scope.kind,scope.id);return <BrowserRuntimeProvider key={scopeKey} scopeKey={scopeKey}><WorkspacePaneHost scope={scope}/></BrowserRuntimeProvider>;
}
function WorkspacePaneHost({ scope }: { scope: LayoutScope }) {
  const { doc: storedDoc } = useLayout(scope);
  const tasksAvailable = useTaskBoardAvailable();
  const doc = useMemo(() => projectVisibleTasks(storedDoc, tasksAvailable), [storedDoc, tasksAvailable]);
  const dock = useFlag("dockEnabled");
  const navigation = useWorkspaceNavigation();
  const revision = navigation?.state.requestId ?? 0;
  const apiRef = useRef<DockviewApi | null>(null);
  const [ready, setReady] = useState(false);
  const syncing = useRef(false);
  const renderedDoc = useRef(doc);
  renderedDoc.current = doc;
  const syncedSizes = useRef<string | null>(null);
  const empty = Object.keys(doc.panes).length === 0;
  useDockKeys();
  useCloseRemovedTerminals(doc, scope);
  useEffect(() => { setFocusedPane(doc.active); }, [doc.active]);
  useEffect(
    () => () => {
      setFocusedPane(null);
    },
    [],
  );

  // a new dock component (another scope, or panes again after none) announces its own api
  // (reset in the cleanup: a dock that is already loaded announces its api in its own effect, which runs before this component's effects of the same commit)
  useEffect(
    () => () => {
      apiRef.current = null;
      setReady(false);
    },
    [scope, empty],
  );

  useEffect(() => {
    setDockController({ scope, api: () => apiRef.current });
    setJumpScope(scope);
    return () => {
      setDockController(null);
      setJumpScope(null);
    };
  }, [scope]);

  // The library follows the doc (a command, an address, a drop).
  useEffect(() => {
    const api = apiRef.current;
    if (api === null || !ready) {
      return;
    }
    syncing.current = true;
    try {
      const sizes = sizesKey(doc.dock);
      syncDock(api, doc, syncedSizes.current !== null && syncedSizes.current !== sizes);
      syncedSizes.current = sizes;
    } finally {
      syncing.current = false;
    }
  }, [doc, ready, revision]);

  const titleOf = useCallback((paneId: PaneId, title: string) => {
    apiRef.current?.getPanel(paneId)?.api.setTitle(title);
    updateLayout(scope, (current) => current.panes[paneId]?.title === title || current.panes[paneId] === undefined ? current : updatePaneRef(current, paneId, { title }));
  }, [scope]);
  const renderPane = useCallback((paneId: PaneId) => <Pane paneId={paneId} scope={scope} titleOf={titleOf} />, [scope, titleOf]);
  const onLayoutChange = useCallback(
    (next: LayoutDoc) => {
      if (!syncing.current) {
        // merge, not replace: a library snapshot taken before the doc changed (a focus the store made after the last render) must not write the old focus back
        updateLayout(scope, (current) => mergeLibraryLayout(current, renderedDoc.current, next));
      }
    },
    [scope],
  );
  const onFocusPane = useCallback((paneId: PaneId) => { if (!syncing.current) updateLayout(scope, (current) => current.active === paneId || current.panes[paneId] === undefined ? current : focusPane(current, paneId)); }, [scope]);
  const onExternalDrop = useCallback((drop: ExternalDrop) => navigate(sessionDropPath(drop.sessionId, drop.edge, drop.paneId)), []);
  const onClosePane = useCallback((paneId: PaneId) => updateLayout(scope, (current) => closeTab(current, paneId)), [scope]);
  const onUpdate = useCallback((change: (current: LayoutDoc) => LayoutDoc) => updateLayout(scope, change), [scope]);
  const headerActions = useMemo(() => function HeaderActions(props: IDockviewHeaderActionsProps) {
    return <DockPlusMenu scope={scope} group={props.group} slot={DockPlusSlot.End} />;
  }, [scope]);
  const afterTabsActions = useMemo(() => function AfterTabsActions(props: IDockviewHeaderActionsProps) {
    return <DockPlusMenu scope={scope} group={props.group} slot={DockPlusSlot.AfterTabs} />;
  }, [scope]);
  const onReadyApi = useCallback((api: DockviewApi) => {
    apiRef.current = api;
    setReady(true);
  }, []);

  return <div data-workspace-host className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <div data-workspace-main-control className="absolute left-0 top-0 z-10 flex h-(--chrome-height) w-(--chrome-height) items-center justify-center"><MainSidebarToggle /></div>
    <RightSidebarToggleOverlay />
    {empty ? (
      <section aria-label="Chat workspace" data-dock-empty="true" className="flex min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        No pane is open
      </section>
    ) : !dock ? <FallbackWorkspace doc={doc} renderPane={renderPane} onFocusPane={onFocusPane} onClosePane={onClosePane} /> : (
    <div data-dock-host="true" data-dock-scope={scope.kind} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <DockHost key={`${scope.kind}:${scope.id}`} doc={doc} renderPane={renderPane} onLayoutChange={onLayoutChange} onReadyApi={onReadyApi} onFocusPane={onFocusPane} onExternalDrop={onExternalDrop} headerActions={headerActions} afterTabsActions={afterTabsActions} onClosePane={onClosePane} onUpdate={onUpdate} />
    </div>
    )}
  </div>;
}

/** Same scoped document and policy as the dock; only the presentation differs. */
function FallbackWorkspace({ doc, renderPane, onFocusPane, onClosePane }: { doc: LayoutDoc; renderPane: (id: string) => ReactNode; onFocusPane: (id: string) => void; onClosePane: (id: string) => void }) {
  const tabs = groupsOf(doc.dock).flatMap((group) => group.tabs);
  return <section aria-label="Chat workspace" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div data-workspace-tab-band className="flex h-(--chrome-height) shrink-0 border-b pl-(--chrome-height)">
    <div role="tablist" aria-label="Workspace tabs" className="flex min-w-0 flex-1 items-center overflow-x-auto lg:[scrollbar-width:none]">
      {tabs.map((id) => <TabPreview key={id} paneId={id} pane={doc.panes[id]} title={doc.panes[id]?.title ?? "Chat"}><button role="tab" aria-selected={doc.active === id} onClick={() => onFocusPane(id)} onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }} onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); event.stopPropagation(); onClosePane(id); } }} onKeyDown={(event) => { if (event.key === "Delete") onClosePane(id); }} className="app-pane-tab flex h-(--chrome-control-height) shrink-0 items-center gap-2 rounded-md px-3 text-sm aria-selected:bg-accent">{isProjectTasksPane(doc, id) ? <KanbanIcon className="size-4 shrink-0" aria-hidden="true" /> : null}<FadeText className="flex-1 text-left">{doc.panes[id]?.title ?? "Chat"}</FadeText>{isProjectTasksPane(doc, id) ? null : <span className="app-tab-close" aria-hidden="true" data-slot="tab-close" onClick={(event) => { event.stopPropagation(); onClosePane(id); }}><span className="relative">{"\u00D7"}</span></span>}</button></TabPreview>)}
    </div>
    </div>
    {tabs.map((id) => <div key={id} hidden={doc.active !== id} className={doc.active === id ? "dock-panel-frame flex min-h-0 min-w-0 flex-1" : "hidden"}><div className="main-surface flex min-h-0 min-w-0 flex-1 overflow-hidden"><PanelGeometry.Provider value={{visible:doc.active===id,revision:0}}>{renderPane(id)}</PanelGeometry.Provider></div></div>)}
  </section>;
}
