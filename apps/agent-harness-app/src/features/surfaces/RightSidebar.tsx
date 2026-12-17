import { FolderTreeIcon, GitBranchIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef } from "react";

import { sidebarResizeHandleClass, sidebarWidthMotion } from "@/components/SidebarToggleIcon";
import { cn } from "cn";
import { useHashPath } from "../../router/Router";
import { useSidebarEntries } from "../../slots/Entries";
import { SlotEntry } from "../../slots/Slot";
import { FileExplorer } from "../files/FileExplorer";
import { useResolvedSession } from "../navigation/WorkspaceNavigation";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { WorkspacesTab } from "../workspaces/WorkspacesTab";
import { KEY_STEP, SIDEBAR_MAX, SIDEBAR_MIN, clampWidth, sidebarEntryKey } from "./Geometry";
import { RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, isRightSidebarKey, setRightSidebarAvailable, setRightSidebarTab, shownWidth, useRightSidebar } from "./RightSidebarState";
import { RightSidebarToggle, RightSidebarToggleSite } from "./RightSidebarToggle";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";

// The right column (slot `app.sidebar.right`): a collapsible, resizable column on the window's right edge beside every screen that has a session or a
// project. Each entry is a tab, and a project adds the built-in Files tab (the file explorer) first. The column exists when there is a tab: with no project and
// no plugin entry the window is unchanged. Its state (closed, open, resizing), width and active tab live in `RightSidebarState.ts` and come back after a route
// change and a reload. Closed, the column is a zero-width frame with nothing inside: it takes no room, and the main area's header holds the toggle.

/** The id of the built-in Files tab in the saved state; a plugin entry id never has this shape. */
const FILES_TAB = "builtin:files";
/** The id of the built-in Workspaces tab (the project's task folders). */
const WORKSPACES_TAB = "builtin:workspaces";

export function RightSidebar() {
  probeCount(ProbeCounter.RightSidebarRender);
  useHashPath();
  const sessionId = useResolvedSession();
  const projectId = useSidebarProject();
  const ctx = useMemo(() => ({ ...(sessionId === undefined ? {} : { sessionId }), ...(projectId === null ? {} : { projectId }) }), [sessionId, projectId]);
  const entries = useSidebarEntries(ctx);
  const { state, tab } = useRightSidebar();
  const drag = useRef<{ x: number; start: number } | null>(null);

  const withFiles = projectId !== null;
  const available = (entries.length > 0 || withFiles) && (sessionId !== undefined || projectId !== null);
  useEffect(() => {
    setRightSidebarAvailable(available);
    return () => setRightSidebarAvailable(false);
  }, [available]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (isRightSidebarKey(event)) {
        event.preventDefault();
        dispatchRightSidebar({ kind: RightSidebarEventKind.Toggle });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(
    () => () => {
      document.body.style.removeProperty("user-select");
      document.body.style.removeProperty("cursor");
    },
    [],
  );

  if (!available) {
    return null;
  }
  const isOpen = state.phase !== RightSidebarPhase.Closed;
  const resizing = state.phase === RightSidebarPhase.Resizing;
  const width = clampWidth(shownWidth(state), window.innerWidth);
  // One frame for every state, so its width animates with the left sidebar's tokens (none while the edge is dragged or under reduced motion) and ends at 0 when closed.
  const frame = (children: ReactNode) => (
    <div data-slot="right-sidebar-frame" data-state={state.phase} style={{ width: isOpen ? width : 0 }} className={cn("relative flex min-h-0 shrink-0", !resizing && sidebarWidthMotion(isOpen))}>
      {children}
    </div>
  );
  if (!isOpen) {
    return frame(null);
  }
  const tabCount = entries.length + (withFiles ? 2 : 0);
  const found = entries.find((entry) => entry.id === tab);
  const workspacesActive = withFiles && tab === WORKSPACES_TAB;
  const filesActive = withFiles && !workspacesActive && (tab === FILES_TAB || found === undefined);
  const active = filesActive || workspacesActive ? null : (found ?? entries[0]!);

  const endDrag = (event: PointerEvent<HTMLElement>, commit: boolean): void => {
    if (drag.current === null) {
      return;
    }
    drag.current = null;
    document.body.style.removeProperty("user-select");
    document.body.style.removeProperty("cursor");
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The capture is already gone.
    }
    dispatchRightSidebar({ kind: commit ? RightSidebarEventKind.DragEnd : RightSidebarEventKind.DragCancel });
  };
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    const next = event.key === "ArrowLeft" ? width + KEY_STEP : event.key === "ArrowRight" ? width - KEY_STEP : event.key === "Home" ? SIDEBAR_MIN : event.key === "End" ? SIDEBAR_MAX : null;
    if (next !== null) {
      event.preventDefault();
      dispatchRightSidebar({ kind: RightSidebarEventKind.SetWidth, width: next });
    }
  };

  return frame(
    <>
      <div className="flex min-h-0 w-full overflow-hidden">
        <aside aria-label="Right sidebar" data-surface="sidebar-right" style={{ width }} className="flex shrink-0 flex-col border-l bg-background">
          <div data-slot="right-sidebar-header" className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-1">
            {tabCount > 1 || withFiles ? (
              <div role="tablist" aria-label="Right sidebar tabs" className="app-tabs h-full flex-1 [--tab-strip-background:transparent]">
                {withFiles ? (
                  <button type="button" role="tab" className="app-tab" aria-label="Files" title="Files" aria-selected={filesActive} onClick={() => setRightSidebarTab(FILES_TAB)}>
                    <FolderTreeIcon className="size-4" />
                  </button>
                ) : null}
                {withFiles ? (
                  <button type="button" role="tab" className="app-tab" aria-label="Workspaces" title="Workspaces" aria-selected={workspacesActive} onClick={() => setRightSidebarTab(WORKSPACES_TAB)}>
                    <GitBranchIcon className="size-4" />
                  </button>
                ) : null}
                {entries.map((entry) => (
                  <button key={entry.id} type="button" role="tab" className="app-tab" aria-selected={entry.id === active?.id} onClick={() => setRightSidebarTab(entry.id)}>
                    {entry.label ?? entry.id}
                  </button>
                ))}
              </div>
            ) : (
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={active!.label ?? active!.id}>{active!.label ?? active!.id}</span>
            )}
            <RightSidebarToggle site={RightSidebarToggleSite.Column} />
          </div>
          {workspacesActive ? (
            <div role="tabpanel" aria-label="Workspaces" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <WorkspacesTab key={projectId} projectId={projectId!} />
            </div>
          ) : active === null ? (
            <div role="tabpanel" aria-label="Files" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <FileExplorer key={`${projectId}:${sessionId ?? ""}`} projectId={projectId!} {...(sessionId === undefined ? {} : { sessionId })} />
            </div>
          ) : (
            <div role={tabCount > 1 || withFiles ? "tabpanel" : undefined} className="min-h-0 flex-1 overflow-auto px-1 py-3">
              <SlotEntry key={sidebarEntryKey(active.id, ctx)} entry={active} ctx={ctx} position={{ index: 0, count: 1 }} />
            </div>
          )}
        </aside>
      </div>
      {/* Outside the clipping box, so the whole 16px hit area straddles the edge as the left sidebar's does. */}
      <div
        data-slot="right-sidebar-resize"
        data-resize-handle="right"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the right sidebar"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
        title="Drag to resize, double click to reset"
        className={cn(sidebarResizeHandleClass, "left-0")}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }
          drag.current = { x: event.clientX, start: width };
          dispatchRightSidebar({ kind: RightSidebarEventKind.DragStart });
          document.body.style.setProperty("user-select", "none");
          document.body.style.setProperty("cursor", "col-resize");
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // No capture (a test DOM): the drag still follows the events it gets.
          }
        }}
        onPointerMove={(event) => {
          if (drag.current !== null) {
            dispatchRightSidebar({ kind: RightSidebarEventKind.DragMove, width: drag.current.start + drag.current.x - event.clientX });
          }
        }}
        onPointerUp={(event) => endDrag(event, true)}
        onPointerCancel={(event) => endDrag(event, false)}
        onDoubleClick={() => dispatchRightSidebar({ kind: RightSidebarEventKind.ResetWidth })}
        onKeyDown={onKey}
      />
    </>,
  );
}
