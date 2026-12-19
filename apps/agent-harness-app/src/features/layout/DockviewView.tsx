import type { DockviewApi, DockviewReadyEvent, IDockviewHeaderActionsProps, IDockviewPanelHeaderProps, IDockviewPanelProps } from "dockview-react";
import { DockviewReact } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { PinIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { FunctionComponent, ReactNode } from "react";
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { occludeBrowsers } from "../browser/Surface";
import { MainSurface } from "../../layout/MainSurface";
import { WindowControlsSpace } from "../shell/WindowControls";
import { RightSidebarPhase, useRightSidebar } from "../surfaces/RightSidebarState";
import { PaneKind, SESSION_DRAG_MIME } from "./Constants";
import "./dock-theme.css";
import { DOCKVIEW_OPTIONS, DOCK_THEME, fromDockview, toDockview } from "./DockviewAdapter";
import { applyDockDragRegions, prepareTabGhost } from "./DockChrome";
import { useWindowFrame } from "../shell/WindowFrameState";
import type { LayoutDoc } from "./Layout";
import { bindOverflowList } from "./OverflowList";
import { bindTabReveal } from "./TabReveal";
import { groupsOf, topRightGroup } from "./Layout";
import { isProjectTasksPane } from "./ProjectTasksIdentity";
import { followSize } from "./SyncResize";
import { RenameTabDialog, TabContextMenu } from "./TabContextMenu";
import type { TabMenuPoint } from "./TabContextMenu";
import { tabIconOf } from "./TabIcons";
import { FadeText } from "@/components/ui/fade-text";
import { TabDragContext, TabDragPhase, TabPreview } from "./TabPreview";
import { isTabColor, TAB_COLOR_PAINT, renameTab } from "./TabMenu";

// The dock library behind the neutral model. Loaded lazily (`DockHost.tsx`), so the library is its own chunk.

export type DropEdge = "left" | "right" | "top" | "bottom" | "center";
/** A sidebar session row dropped on the dock: on `edge` of the pane `paneId` (none when the drop was on empty space). */
export type ExternalDrop = { readonly sessionId: string; readonly edge: DropEdge; readonly paneId?: string };

export type DockviewViewProps = {
  readonly doc: LayoutDoc;
  /** What a pane shows; the host decides by the pane id. */
  readonly renderPane: (paneId: string) => ReactNode;
  readonly onLayoutChange: (doc: LayoutDoc) => void;
  /** The library is ready: the host may keep the api (to focus or maximise a pane). */
  readonly onReadyApi?: (api: DockviewApi) => void;
  /** The active pane changed (a click on a pane or tab, or a command). */
  readonly onFocusPane?: (paneId: string) => void;
  /** A session row of the sidebar was dropped on the dock. */
  readonly onExternalDrop?: (drop: ExternalDrop) => void;
  /** What the right end of each group's tab header draws (the "+" menu). A stable component. */
  /** The close mark of a tab was pressed. */
  readonly onClosePane?: (paneId: string) => void;
  /** Change the layout doc (the tab menu: pin, colour, title, close others, move to a split). */
  readonly onUpdate?: (change: (doc: LayoutDoc) => LayoutDoc) => void;
  readonly headerActions?: FunctionComponent<IDockviewHeaderActionsProps>;
  /** What is drawn right after the last tab (the library's left actions): the "+" while the tabs fit. A stable component. */
  readonly afterTabsActions?: FunctionComponent<IDockviewHeaderActionsProps>;
};

type PaneParams = { paneId: string };

/** What the close mark of a tab does: the host closes the pane through the layout (`closePane`, which also closes the Tasks tab of a chat); without a host the library closes the panel. */
const CloseTab = createContext<((paneId: string) => void) | null>(null);
const LayoutContext = createContext<LayoutDoc | null>(null);
const UpdateLayout = createContext<DockviewViewProps["onUpdate"]>(undefined);
const NativeLayoutRevision = createContext(0);
import { PanelGeometry } from "./PaneGeometry";
import { createHoldGate } from "../../lib/ResizeHoldGate";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
export { useDockPanelGeometry,useDockPanelVisible } from "./PaneGeometry";

/** Reserve the one workspace control's existing tab-band space in the top-left
 * group (or the maximized group). The control itself lives outside every group. */
function MainHeaderSpace({ containerApi, api, group }: IDockviewHeaderActionsProps) {
  const doc = useContext(LayoutContext);
  const subscribe = useCallback((listener: () => void) => {
    const subscription = containerApi.onDidMaximizedGroupChange(listener);
    return () => subscription.dispose();
  }, [containerApi]);
  const responsible = useSyncExternalStore(subscribe, () => containerApi.hasMaximizedGroup() ? api.isMaximized() : group.id === (doc === null ? undefined : groupsOf(doc.dock)[0]?.id), () => false);
  return responsible ? <div data-workspace-main-space aria-hidden="true" className="h-(--chrome-height) w-(--chrome-height) shrink-0" /> : null;
}

/** Reserve the room of the right sidebar's toggle at the end of the top-right group's tab band while the sidebar is closed (the toggle itself sits over it, in `PaneHost`). */
function RightHeaderSpace({ containerApi, api, group }: IDockviewHeaderActionsProps) {
  const doc = useContext(LayoutContext);
  const { state, available } = useRightSidebar();
  const subscribe = useCallback((listener: () => void) => {
    const subscription = containerApi.onDidMaximizedGroupChange(listener);
    return () => subscription.dispose();
  }, [containerApi]);
  const responsible = useSyncExternalStore(subscribe, () => containerApi.hasMaximizedGroup() ? api.isMaximized() : group.id === (doc === null ? undefined : topRightGroup(doc.dock)?.id), () => false);
  const closed = state.phase === RightSidebarPhase.Closed;
  if (!responsible) return null;
  return <>
    {available && closed ? <div data-workspace-right-space aria-hidden="true" className="h-(--chrome-height) w-(--chrome-height) shrink-0" /> : null}
    {available && !closed ? null : <WindowControlsSpace />}
  </>;
}

/**
 * The tab of a pane. The library draws it inside an element with role "tab", so a button in it is an interactive control inside one (axe: nested-interactive).
 * The close mark is therefore a plain click target for the pointer; the keyboard closes a pane with the "Close pane" command.
 */
function DockTab({ api }: IDockviewPanelHeaderProps) {
  const closeTab = useContext(CloseTab);
  const doc = useContext(LayoutContext);
  const update = useContext(UpdateLayout);
  const [menuAt, setMenuAt] = useState<TabMenuPoint | null>(null);
  const [renaming, setRenaming] = useState(false);
  const ref = doc?.panes[api.id];
  const tasks = doc !== null && isProjectTasksPane(doc, api.id);
  const pinned = tasks || ref?.pinned === true;
  const colorName = ref?.color;
  const color = isTabColor(colorName) ? TAB_COLOR_PAINT[colorName] : null;
  // The agent a chat tab's session is bound to picks the role icon (`sessions.agent.get`: the binding, or none when the session runs as the host's own agent).
  const client = useClient();
  const chatSessionId = ref?.kind === PaneKind.Chat ? ref.sessionId : undefined;
  const bound = useQuery({ queryKey: keys.sessions.agent(chatSessionId ?? ""), queryFn: () => client.sessions.agent.get({ sessionId: chatSessionId as string }), enabled: chatSessionId !== undefined, retry: false });
  const TabIcon = ref === undefined ? null : tabIconOf(ref.kind, bound.data?.binding?.agentId);
  const [title, setTitle] = useState(api.title);
  useEffect(() => {
    setTitle(api.title);
    const subscription = api.onDidTitleChange((change) => setTitle(change.title));
    return () => subscription.dispose();
  }, [api]);
  return (
    <TabPreview paneId={api.id} pane={ref} title={title ?? ""}>
    <div className="dv-default-tab gap-2"
      onMouseDown={(event) => { if (event.button === 1) { event.preventDefault(); event.stopPropagation(); } }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault(); event.stopPropagation();
        if (!pinned) { if (closeTab === null) api.close(); else closeTab(api.id); }
      }}
      onContextMenu={update === undefined || doc === null ? undefined : (event) => { event.preventDefault(); setMenuAt({ x: event.clientX, y: event.clientY }); }}>
      {color === null ? null : <span data-tab-color className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />}
      {TabIcon === null ? null : <TabIcon data-tab-icon className="size-4 shrink-0" aria-hidden="true" />}
      {pinned && !tasks ? <PinIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
      <FadeText className="dv-default-tab-content">{title}</FadeText>
      {pinned ? null : <div
        className="dv-default-tab-action"
        aria-hidden="true"
        onPointerDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          if (closeTab === null) {
            api.close();
          } else {
            closeTab(api.id);
          }
        }}
      >
        <svg height="11" width="11" viewBox="0 0 28 28" focusable="false" className="dv-svg">
          <path d="M2.1 27.3L0 25.2L11.55 13.65L0 2.1L2.1 0L13.65 11.55L25.2 0L27.3 2.1L15.75 13.65L27.3 25.2L25.2 27.3L13.65 15.75L2.1 27.3Z" />
        </svg>
      </div>}
      {update === undefined || doc === null ? null : <TabContextMenu doc={doc} paneId={api.id} point={menuAt} update={update} onRename={() => { setMenuAt(null); setRenaming(true); }} onClose={() => setMenuAt(null)} />}
      {renaming && update !== undefined ? <RenameTabDialog open title={title ?? ""} onSave={(next) => { update((current) => renameTab(current, api.id, next)); if (next.trim() !== "") api.setTitle(next.trim()); }} onClose={() => setRenaming(false)} /> : null}
    </div>
    </TabPreview>
  );
}

const carriesSession = (event: unknown): event is DragEvent => typeof DragEvent !== "undefined" && event instanceof DragEvent && event.dataTransfer?.types.includes(SESSION_DRAG_MIME) === true;

export default function DockviewView({ doc, renderPane, onLayoutChange, onReadyApi, onFocusPane, onExternalDrop, headerActions, afterTabsActions, onClosePane, onUpdate }: DockviewViewProps) {
  const frame = useWindowFrame();
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const dockApi = useRef<DockviewApi | null>(null);
  useEffect(() => {
    for (const group of dockApi.current?.groups ?? []) applyDockDragRegions(group.element, frame);
  }, [frame]);
  // Idle --panel pointer drag--> Dragging --matching up/cancel/blur/Escape--> Idle.
  // Dockview still owns the payload, insertion boundary and persisted reorder.
  const [tabDragPhase, setTabDragPhase] = useState<(typeof TabDragPhase)[keyof typeof TabDragPhase]>(TabDragPhase.Idle);
  const dragOcclusion = useRef<(() => void) | null>(null);
  const dragPointerId = useRef<number | null>(null);
  const menuOcclusion = useRef<(() => void) | null>(null);
  const beginDrag = (): void => { dragOcclusion.current ??= occludeBrowsers(); };
  const beginMenu = (): void => { menuOcclusion.current ??= occludeBrowsers(); };
  // Dockview owns the pointer ghost and drop targets. Cancel its gesture through
  // the same pointercancel path on Escape/blur/unmount, including ghost cleanup.
  useEffect(() => {
    const release = (): void => { dragPointerId.current=null; setTabDragPhase(TabDragPhase.Idle); dragOcclusion.current?.(); dragOcclusion.current=null; menuOcclusion.current?.(); menuOcclusion.current=null; };
    const pointerEnd = (event: PointerEvent): void => { if (dragPointerId.current === event.pointerId) release(); };
    const cancel = (): void => {
      const pointerId = dragPointerId.current;
      if (pointerId !== null) window.dispatchEvent(new PointerEvent("pointercancel", { pointerId }));
      release();
    };
    const key = (event: KeyboardEvent): void => { if (["Escape","Enter"].includes(event.key)) cancel(); };
    window.addEventListener("dragend",release,true);window.addEventListener("drop",release,true);window.addEventListener("pointerdown",cancel,true);window.addEventListener("pointerup",pointerEnd,true);window.addEventListener("pointercancel",pointerEnd,true);window.addEventListener("blur",cancel);window.addEventListener("keydown",key,true);
    return () => { cancel();window.removeEventListener("dragend",release,true);window.removeEventListener("drop",release,true);window.removeEventListener("pointerdown",cancel,true);window.removeEventListener("pointerup",pointerEnd,true);window.removeEventListener("pointercancel",pointerEnd,true);window.removeEventListener("blur",cancel);window.removeEventListener("keydown",key,true); };
  }, []);
  const rightActions = useMemo(() => function RightActions(props: IDockviewHeaderActionsProps) {
    return <>{headerActions === undefined ? null : createElement(headerActions, props)}<RightHeaderSpace {...props} /></>;
  }, [headerActions]);
  const rootRef = useRef<HTMLDivElement>(null);
  const stopFollowing = useRef<(() => void) | null>(null);
  const stopLayoutGate = useRef<(() => void) | null>(null);
  useEffect(() => () => { stopFollowing.current?.(); stopLayoutGate.current?.(); }, []);
  // The list of hidden tabs floats over the panes, as a menu does: the native browser surfaces step aside while it is open (the next pointerdown, Escape or Enter above also release).
  useEffect(() => (rootRef.current === null ? undefined : bindOverflowList(rootRef.current, { onOpen: beginMenu, onClose: () => { menuOcclusion.current?.(); menuOcclusion.current = null; } })), []);
  const [nativeLayoutRevision,setNativeLayoutRevision] = useState(0);
  useEffect(() => (rootRef.current === null ? undefined : bindTabReveal(rootRef.current)), []);
  const docRef = useRef(doc);
  docRef.current = doc;
  // The library fires layout changes while it is taken down (an empty grid): once this view is gone none may reach the host, or a dock that closes would save its panes as none.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      dockApi.current = null;
    };
  }, []);
  const components = useMemo(() => {
    const Pane = (props: IDockviewPanelProps<PaneParams>) => {
      const subscribe = useCallback((listener: () => void) => {
        const subscription = props.api.onDidVisibilityChange(listener);
        return () => subscription.dispose();
      }, [props.api]);
      const visible = useSyncExternalStore(subscribe, () => props.api.isVisible, () => false);
      const revision = useContext(NativeLayoutRevision);
      const geometry = useMemo(() => ({ visible, revision }), [visible, revision]);
      return <PanelGeometry.Provider value={geometry}>
        <div className="dock-panel-frame flex h-full w-full min-h-0 min-w-0 flex-col">
          <MainSurface>{renderPane(props.params.paneId)}</MainSurface>
        </div>
      </PanelGeometry.Provider>;
    };
    return Object.fromEntries(Object.values(PaneKind).map((kind) => [kind, Pane]));
  }, [renderPane]);

  const onReady = (event: DockviewReadyEvent) => {
    dockApi.current = event.api;
    event.api.fromJSON(toDockview(docRef.current) as never);
    for (const group of event.api.groups) applyDockDragRegions(group.element, frameRef.current);
    event.api.onDidAddGroup((group) => applyDockDragRegions(group.element, frameRef.current));
    // The header void is a window grab area, not a way to move a whole dock group.
    // Individual tabs retain their native reorder and split-dock behavior.
    event.api.onWillDragGroup(({ nativeEvent }) => nativeEvent.preventDefault());
    event.api.onWillDragPanel(({ nativeEvent }) => {
      if (!(nativeEvent instanceof PointerEvent)) return;
      const pointerId = nativeEvent.pointerId;
      dragPointerId.current = pointerId;
      beginDrag();
      setTabDragPhase(TabDragPhase.Dragging);
      // The backend creates its ghost after this hook. Keep its ownership and
      // renderer; remove only duplicated focus/ARIA ids once the clone exists.
      queueMicrotask(() => {
        if (!live.current || dragPointerId.current !== pointerId) return;
        const ghost = rootRef.current?.ownerDocument.querySelector<HTMLElement>(".dv-tab-ghost-drag");
        if (ghost !== null && ghost !== undefined) prepareTabGhost(ghost);
      });
    });
    // During a panel drag (lib/ResizeHold.ts) the layout events are not handled one by one: the gate remembers that one came, and handles the final layout once when the drag ends.
    const layoutGate = createHoldGate(() => {
      if(live.current)setNativeLayoutRevision(value=>value+1);
      // A dock with no measured size (hidden, not laid out yet) serializes its grid as NaN: that is no layout to keep, and reading it as one would save the default over the person's panes.
      const json = event.api.toJSON();
      if (live.current && json.grid.width > 0 && json.grid.height > 0) {
        onLayoutChange(fromDockview(json, docRef.current));
      }
    });
    stopLayoutGate.current = layoutGate.dispose;
    event.api.onDidLayoutChange(() => {
      probeCount(ProbeCounter.LayoutChanged);
      layoutGate.request();
    });
    if (onFocusPane !== undefined) {
      event.api.onDidActivePanelChange((change) => {
        if (live.current && change.panel !== undefined) {
          onFocusPane(change.panel.id);
        }
      });
    }
    if (onExternalDrop !== undefined) {
      // A sidebar row is not a dock panel, so the library calls it "unhandled": accept it to get the drop overlay, then read the session from the drag data.
      event.api.onUnhandledDragOver((over) => {
        if (carriesSession(over.nativeEvent)) {
          over.accept();
        }
      });
      event.api.onDidDrop((drop) => {
        const native = drop.nativeEvent;
        const sessionId = carriesSession(native) ? native.dataTransfer?.getData(SESSION_DRAG_MIME) : undefined;
        if (live.current && sessionId) {
          const paneId = drop.group?.activePanel?.id ?? drop.panel?.id;
          onExternalDrop({ sessionId, edge: drop.position, ...(paneId === undefined ? {} : { paneId }) });
        }
      });
    }
    if (rootRef.current !== null) stopFollowing.current = followSize(rootRef.current, event.api);
    onReadyApi?.(event.api);
  };

  return (
    <div ref={rootRef} data-native-dock-root className="relative isolate h-full w-full min-w-0 overflow-hidden" onDragEnterCapture={beginDrag} onContextMenuCapture={beginMenu}>
      <TabDragContext.Provider value={tabDragPhase}>
      <NativeLayoutRevision.Provider value={nativeLayoutRevision}><LayoutContext.Provider value={doc}><UpdateLayout.Provider value={onUpdate}><CloseTab.Provider value={onClosePane ?? null}>
        <DockviewReact components={components} defaultTabComponent={DockTab} prefixHeaderActionsComponent={MainHeaderSpace} leftHeaderActionsComponent={afterTabsActions} rightHeaderActionsComponent={rightActions} onReady={onReady} theme={DOCK_THEME} {...DOCKVIEW_OPTIONS} />
      </CloseTab.Provider></UpdateLayout.Provider></LayoutContext.Provider></NativeLayoutRevision.Provider>
      </TabDragContext.Provider>
    </div>
  );
}
