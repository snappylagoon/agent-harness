import { useQuery } from "@tanstack/react-query";
import type { DockviewApi, IDockviewHeaderActionsProps } from "dockview-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "cn";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { pathFor } from "../../router/Router";
import { ChatView } from "../../screens/chat/ChatScreen";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { normalizeAddress, reasonText } from "../browser/Address";
import type { AddressReason } from "../browser/Address";
import { BrowserPane } from "../browser/BrowserPane";
import { ChangesPane } from "../changes/ChangesPane";
import { AttentionState } from "../attention/Attention";
import { StateDot } from "../attention/StateDot";
import { setJumpScope } from "../attention/useAttention";
import { ISSUE_STATE } from "../board/Board";
import { TasksPane, ownIssues, useTasksScope } from "../board/TasksPane";
import { useIssues } from "../board/useBoard";
import { useIsOrchestrator } from "../tabs/useIsOrchestrator";
import { useSessionWatch } from "../chat/useSessionWatch";
import { Button } from "@/components/ui/button";
import { usePaneEntries, usePaneReplacements } from "../../slots/Entries";
import { EntryPlaceholder } from "../../slots/Placeholder";
import { ErrorBoundary } from "../../lib/ErrorBoundary";
import { probeRender } from "../../lib/RenderProbe";
import { UiSlot } from "../../slots/Slots";
import type { Contribution, PaneSlotContext } from "../../slots/Slots";
import { SlotEntry } from "../../slots/Slot";
import { useTerminalsAvailable } from "../terminal/Available";
import { TerminalPane } from "../terminal/TerminalPane";
import { useCloseRemovedTerminals } from "../terminal/useCloseRemoved";
import { useRootScope } from "../sessions/RootSession";
import { sessionName } from "../sessions/Edit";
import { Axis, LayoutScopeKind, MAX_CHAT_PANES, PaneKind } from "./Constants";
import { DockHost } from "./DockHost";
import { DockPlusMenu } from "./DockPlusMenu";
import { fromDockview, rendererOf, sameArrangement, sizesKey, toDockview } from "./DockviewAdapter";
import type { DropEdge, ExternalDrop } from "./DockviewView";
import { setFocusedPane } from "./FocusedPane";
import { rememberLastChat, settleLastChat } from "./LastPlace";
import { chatPanesToSuspend, closePane, delegateTasksWanted, ensureTasksPane, focusPane, groupOfPane, groupsOf, newChatPaneId, openPane, openSessionPane, setPaneUrl, splitActive, updatePaneRef } from "./Layout";
import type { DockTree, LayoutDoc, LayoutScope, PaneId } from "./Layout";
import { getLayout, updateLayout, useLayout } from "./LayoutStore";
import { placePluginPane } from "./Placement";
import { PaneContext, paneIsReadOnly as paneIsReadOnlyOf } from "./PaneContext";
import type { PaneContextValue } from "./PaneContext";
import { setDockController, useDockKeys } from "./useDockKeys";

// The dock of the chat route (behind `dockEnabled`): the layout doc of the current scope drawn by the dock library, one pane per chat or Tasks view.
// Every chat pane holds its OWN session and keeps streaming live while another pane has focus (each `ChatWorkspace` follows its session; the feeds are
// shared, `SessionFeeds.ts`). Focus decides only the keyboard, `mark_seen` and the address: the hash follows the focused chat pane. The kinds the
// build can draw are `paneKindsAvailable`.

const GLOBAL_SCOPE: LayoutScope = { kind: LayoutScopeKind.Global, id: "" };

/** The pane kinds this build can draw: chats, Tasks, Browser and Changes always, terminals only when the host advertises them (`meta.info`, `features.terminals`), plugin panes only when a plugin offers an `app.pane` entry. */
export const paneKindsAvailable = (host: { readonly terminals: boolean; readonly pluginPanes?: boolean } = { terminals: false }): readonly PaneKind[] => [
  PaneKind.Chat,
  PaneKind.Tasks,
  PaneKind.Browser,
  PaneKind.Changes,
  ...(host.terminals ? [PaneKind.Terminal] : []),
  ...(host.pluginPanes === true ? [PaneKind.Plugin] : []),
];

const hasSession = (doc: LayoutDoc, sessionId: string): boolean => Object.values(doc.panes).some((ref) => ref.sessionId === sessionId);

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
  if (doc.active !== null && api.activePanel?.id !== doc.active) {
    api.getPanel(doc.active)?.api.setActive();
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

/**
 * A chat pane of an orchestrator gets its Tasks tab before it (once per pane: closing the tab keeps it closed until the pane is opened again). So does a delegate
 * opened on its own route, whose root chat is not open (`delegateTasksWanted`): its Tasks tab has the "This agent" and "Whole chat" switch. Draws nothing.
 */
function TasksTabOfOrchestrator({ sessionId, scope }: { sessionId: string; scope: LayoutScope }) {
  const orchestrator = useIsOrchestrator(sessionId, false);
  const root = useRootScope(sessionId);
  const { doc } = useLayout(scope);
  const added = useRef(false);
  useEffect(() => {
    if (added.current) {
      return;
    }
    if (orchestrator === true || (root.ready && delegateTasksWanted(doc, sessionId, root.rootId))) {
      added.current = true;
      updateLayout(scope, (current) => ensureTasksPane(current, sessionId));
    }
  }, [orchestrator, root.ready, root.rootId, doc, sessionId, scope]);
  return null;
}

/** The Tasks pane: the board of the chat, its tab titled with the number of open issues. */
function TasksBody({ paneId, sessionId, titleOf }: { paneId: PaneId; sessionId: string; titleOf: (paneId: PaneId, title: string) => void }) {
  const scope = useTasksScope(sessionId);
  const issues = useIssues({ kind: "session", sessionId: scope.rootId ?? sessionId });
  const open = ownIssues(scope.ownNumber)(issues.data ?? []).filter((issue) => issue.state !== ISSUE_STATE.Closed).length;
  useEffect(() => {
    titleOf(paneId, open > 0 ? `Tasks (${open})` : "Tasks");
  }, [paneId, open, titleOf]);
  return <TasksPane sessionId={sessionId} />;
}

/** The tab title of a browser pane: the host and port of its page, else "Browser". */
const browserTitle = (url: string): string => {
  try {
    return new URL(url).host || "Browser";
  } catch {
    return "Browser";
  }
};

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
  const waiting = useWaiting();
  const ref = doc.panes[paneId];
  const sessionId = ref?.sessionId ?? null;
  const focused = doc.active === paneId;
  const hidden = groupsOf(doc.dock).flatMap((group) => group.tabs.filter((id) => id !== group.active));
  const suspended = chatPanesToSuspend(doc, hidden).includes(paneId);
  const readOnly = useMemo(() => paneIsReadOnlyOf(doc, paneId), [doc, paneId]);
  // an address a plugin sets goes through the same rule as the one a person types (only loopback); a refusal is shown with the built-in's own text
  const pluginEntries = usePaneEntries();
  const [refusal, setRefusal] = useState<AddressReason | null>(null);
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
        const result = normalizeAddress(url);
        setRefusal(result.ok ? null : result.reason);
        if (result.ok) {
          updateLayout(scope, (current) => setPaneUrl(current, paneId, result.url));
        }
      },
    }),
    [scope, paneId, pluginEntries],
  );
  const paneRef = useMemo<PaneContextValue["ref"]>(() => (ref === undefined ? null : { kind: ref.kind, terminalId: ref.terminalId ?? null, url: ref.url ?? null }), [ref?.kind, ref?.terminalId, ref?.url]);
  const value = useMemo<PaneContextValue>(() => ({ paneId, sessionId, ref: paneRef, focused, readOnly, actions }), [paneId, sessionId, paneRef, focused, readOnly, actions]);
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
  // a browser pane has no session: its tab is named by the host of its page
  const browserUrl = ref?.kind === PaneKind.Browser ? (ref.url ?? "") : null;
  useEffect(() => {
    if (browserUrl !== null) {
      titleOf(paneId, browserTitle(browserUrl));
    }
  }, [paneId, browserUrl, titleOf]);
  const onNavigate = useCallback((url: string): void => updateLayout(scope, (current) => setPaneUrl(current, paneId, url)), [scope, paneId]);
  const terminals = useTerminalsAvailable();
  const focus = (): void => updateLayout(scope, (current) => (current.active === paneId ? current : focusPane(current, paneId)));
  let body: ReactNode = null;
  if (ref?.kind === PaneKind.Chat && sessionId !== null) {
    body = suspended ? (
      <SuspendedChat sessionId={sessionId} />
    ) : (
      <>
        <TasksTabOfOrchestrator sessionId={sessionId} scope={scope} />
        <div className="flex min-h-0 min-w-0 flex-1">
          <ChatView key={sessionId} sessionId={sessionId} />
        </div>
      </>
    );
  } else if (ref?.kind === PaneKind.Tasks && sessionId !== null) {
    body = <TasksBody paneId={paneId} sessionId={sessionId} titleOf={titleOf} />;
  } else if (ref?.kind === PaneKind.Browser) {
    body = <BrowserPane url={ref.url} onNavigate={onNavigate} />;
  } else if (ref?.kind === PaneKind.Changes) {
    body = <ChangesPane sessionId={sessionId} />;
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
            {reasonText(refusal)}
          </p>
        )}
        {body}
      </div>
    </PaneContext.Provider>
  );
}

// ---- the host

/** What a session row dropped on the dock does: focus it when open, else add it as a tab (center) or split next to the pane it was dropped on. */
export function applyExternalDrop(doc: LayoutDoc, drop: ExternalDrop): LayoutDoc {
  const chats = Object.values(doc.panes).filter((ref) => ref.kind === PaneKind.Chat);
  const open = Object.entries(doc.panes).find(([, ref]) => ref.kind === PaneKind.Chat && ref.sessionId === drop.sessionId);
  if (open !== undefined) {
    return focusPane(doc, open[0]);
  }
  if (drop.paneId === undefined || doc.panes[drop.paneId] === undefined) {
    return openSessionPane(doc, drop.sessionId, { mode: "focus-or-replace" });
  }
  if (chats.length >= MAX_CHAT_PANES) {
    return focusPane(doc, drop.paneId);
  }
  const target = focusPane(doc, drop.paneId);
  const id = newChatPaneId(target, drop.sessionId);
  const ref = { kind: PaneKind.Chat, sessionId: drop.sessionId };
  const edge: DropEdge = drop.edge;
  if (edge === "center") {
    return openPane(target, id, ref);
  }
  return splitActive(target, edge === "left" || edge === "right" ? Axis.Row : Axis.Column, id, ref);
}

const focusedSessionOf = (doc: LayoutDoc): string | null => {
  const ref = doc.active === null ? undefined : doc.panes[doc.active];
  return ref?.kind === PaneKind.Chat ? (ref.sessionId ?? null) : null;
};

/** Replace the address without a history entry: moving between panes is not navigation. */
const replaceHash = (path: string): void => window.location.replace(`#${path}`);

export function PaneHost({ sessionId: routeId }: { sessionId: string }) {
  const root = useRootScope(routeId === "" ? null : routeId);
  const [scope, setScope] = useState<LayoutScope>(GLOBAL_SCOPE);
  const { doc } = useLayout(scope);
  const apiRef = useRef<DockviewApi | null>(null);
  const [ready, setReady] = useState(false);
  const syncing = useRef(false);
  const syncedSizes = useRef<string | null>(null);
  const routeRef = useRef(routeId);
  routeRef.current = routeId;
  useDockKeys();
  useCloseRemovedTerminals(doc, scope);

  // The scope is the project of the open session, else the global one; it stays while the open session is in its doc (a focus move to a pane of another project does not swap docs).
  useEffect(() => {
    if (!root.ready) {
      return;
    }
    const wanted: LayoutScope = root.projectId === null ? GLOBAL_SCOPE : { kind: LayoutScopeKind.Project, id: root.projectId };
    if ((wanted.kind !== scope.kind || wanted.id !== scope.id) && !hasSession(getLayout(scope), routeId)) {
      setScope(wanted);
    }
  }, [root.ready, root.projectId, routeId, scope]);

  // An address to a session opens it: focus the pane that shows it, else show it in the focused group. The dock is never remounted for it. It waits until the
  // scope is the session's own (a session of another project must not replace a pane of the scope the dock still shows): the scope effect above moves the dock first. That holds for an empty dock too: before the root is read the scope is the global one, and a session opened then would be saved in the global layout instead of its project's (what a restart on a project chat did).
  const empty = Object.keys(doc.panes).length === 0;
  const wantedScope = root.projectId === null ? GLOBAL_SCOPE : { kind: LayoutScopeKind.Project, id: root.projectId };
  const inScope = root.reading === "failed" || (root.ready && wantedScope.kind === scope.kind && wantedScope.id === scope.id) || hasSession(getLayout(scope), routeId);
  useEffect(() => {
    if (routeId !== "" && inScope) {
      updateLayout(scope, (current) => (focusedSessionOf(current) === routeId ? current : openSessionPane(current, routeId, { mode: "focus-or-replace" })));
    }
  }, [routeId, scope, inScope]);

  // The focused pane is the one with the keyboard; the address follows it.
  const focusedSession = focusedSessionOf(doc);
  const openChats = groupsOf(doc.dock).flatMap((group) => group.tabs.flatMap((id) => (doc.panes[id]?.kind === PaneKind.Chat ? [doc.panes[id]?.sessionId ?? ""] : []))).filter((id) => id !== "");
  const openChatsKey = openChats.join(",");
  useEffect(() => {
    setFocusedPane(doc.active);
  }, [doc.active]);
  // Until the address has been opened once (the focused pane is the address's session), a saved layout with another pane focused must not rewrite the address: that is how a link to a session is lost on load.
  const addressOpened = useRef(routeId === "");
  useEffect(() => {
    if (focusedSession === routeRef.current) {
      addressOpened.current = true;
    } else if (focusedSession !== null && addressOpened.current) {
      replaceHash(pathFor(SESSION_ROUTE, { id: focusedSession }));
    }
    if (addressOpened.current) {
      settleLastChat(focusedSession, openChats);
    }
  }, [focusedSession, openChatsKey]);
  // no pane left: the next start opens on a new chat, not on a chat that was closed
  const hadPanes = useRef(false);
  useEffect(() => {
    if (!empty) {
      hadPanes.current = true;
    } else if (hadPanes.current) {
      rememberLastChat(null);
    }
  }, [empty]);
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
      setTimeout(() => {
        syncing.current = false;
      }, 0);
    }
  }, [doc, ready]);

  const titleOf = useCallback((paneId: PaneId, title: string) => apiRef.current?.getPanel(paneId)?.api.setTitle(title), []);
  const renderPane = useCallback((paneId: PaneId) => <Pane paneId={paneId} scope={scope} titleOf={titleOf} />, [scope, titleOf]);
  const onLayoutChange = useCallback(
    (next: LayoutDoc) => {
      if (!syncing.current) {
        updateLayout(scope, () => next);
      }
    },
    [scope],
  );
  const onFocusPane = useCallback((paneId: PaneId) => updateLayout(scope, (current) => (current.active === paneId || current.panes[paneId] === undefined ? current : focusPane(current, paneId))), [scope]);
  const onExternalDrop = useCallback((drop: ExternalDrop) => updateLayout(scope, (current) => applyExternalDrop(current, drop)), [scope]);
  const onClosePane = useCallback((paneId: PaneId) => updateLayout(scope, (current) => closePane(current, paneId)), [scope]);
  const headerActions = useMemo(() => function HeaderActions(props: IDockviewHeaderActionsProps) {
    return <DockPlusMenu scope={scope} group={props.group} />;
  }, [scope]);
  const onReadyApi = useCallback((api: DockviewApi) => {
    apiRef.current = api;
    setReady(true);
  }, []);

  if (empty && routeId !== "" && root.reading === "pending") {
    return null; // the scope of the address is not known yet: neither the empty state nor a pane
  }
  if (empty) {
    return (
      <section aria-label="Chat workspace" data-dock-empty="true" className="flex min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        No pane is open
      </section>
    );
  }
  return (
    <div data-dock-host="true" data-dock-scope={scope.kind} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <DockHost key={`${scope.kind}:${scope.id}`} doc={doc} renderPane={renderPane} onLayoutChange={onLayoutChange} onReadyApi={onReadyApi} onFocusPane={onFocusPane} onExternalDrop={onExternalDrop} headerActions={headerActions} onClosePane={onClosePane} />
    </div>
  );
}
