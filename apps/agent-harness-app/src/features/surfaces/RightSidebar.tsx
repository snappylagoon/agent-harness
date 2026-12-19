import { FolderTreeIcon, GitBranchIcon } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo } from "react";

import { sidebarResizeHandleClass, sidebarWidthMotion } from "@/components/SidebarToggleIcon";
import { cn } from "cn";
import { useHashPath } from "../../router/Router";
import { useSidebarEntries } from "../../slots/Entries";
import { SlotEntry } from "../../slots/Slot";
import { FileExplorer } from "../files/FileExplorer";
import { useResolvedSession } from "../navigation/WorkspaceNavigation";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { WorkspacesTab } from "../workspaces/WorkspacesTab";
import { RIGHT_WIDTH_VARIABLE, KEY_STEP, SIDEBAR_MAX, SIDEBAR_MIN, clampWidth, sidebarEntryKey } from "./Geometry";
import { RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, getRightSidebar, isRightSidebarKey, setRightSidebarAvailable, setRightSidebarTab, useRightSidebar } from "./RightSidebarState";
import { WindowControlsSpace } from "../shell/WindowControls";
import { dragRegionProps } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";
import { RightSidebarToggle, RightSidebarToggleSite } from "./RightSidebarToggle";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
import { useResizeDrag } from "../../lib/useResizeDrag";

// The right column (slot `app.sidebar.right`): a collapsible, resizable column on the window's right edge beside every screen that has a session or a
// project. Each entry is a tab, and a project adds the built-in Files tab (the file explorer) first. The column exists when there is a tab: with no project and
// no plugin entry the window is unchanged. Its state (closed, open, resizing), width and active tab live in `RightSidebarState.ts` and come back after a route
// change and a reload. Closed, the column is a zero-width frame with nothing inside: it takes no room, and the main area's header holds the toggle.

/** The id of the built-in Files tab in the saved state; a plugin entry id never has this shape. */
const FILES_TAB = "builtin:files";
/** The id of the built-in Workspaces tab (the project's task folders). */
const WORKSPACES_TAB = "builtin:workspaces";

export function RightSidebar() {
  const windowFrame = useWindowFrame();
  probeCount(ProbeCounter.RightSidebarRender);
  useHashPath();
  const sessionId = useResolvedSession();
  const projectId = useSidebarProject();
  const ctx = useMemo(() => ({ ...(sessionId === undefined ? {} : { sessionId }), ...(projectId === null ? {} : { projectId }) }), [sessionId, projectId]);
  const entries = useSidebarEntries(ctx);
  const { state, tab } = useRightSidebar();
  // The drag writes an inline `width` (px) on the frame and the aside (once per frame) and the handle's `aria-valuenow`, never the width variable; the store gets one `SetWidth` at release, then the inline widths React renders are put back.
  const drag = useResizeDrag((event) => {
    const handle = event.currentTarget;
    const frameNode = handle.closest<HTMLElement>("[data-slot=right-sidebar-frame]");
    const aside = frameNode?.querySelector<HTMLElement>("aside") ?? null;
    const boxes = [frameNode, aside].flatMap((box) => (box ? [{ box, saved: box.style.width }] : []));
    const restore = (): void => {
      for (const { box, saved } of boxes) box.style.width = saved;
    };
    const startX = event.clientX;
    const start = clampWidth(getRightSidebar().state.width, window.innerWidth);
    const widthAt = (x: number): number => clampWidth(start + startX - x, window.innerWidth);
    const paint = (next: number): void => {
      if (aside === null || !aside.isConnected) return; // the column was closed under the drag: nothing to draw
      for (const { box } of boxes) {
        box.style.width = `${next}px`;
        probeCount(ProbeCounter.DragWidthWrite);
      }
      handle.setAttribute("aria-valuenow", String(next));
    };
    return {
      mark: frameNode,
      resize: (x) => paint(widthAt(x)),
      finish: (x) => {
        const next = widthAt(x);
        paint(next);
        dispatchRightSidebar({ kind: RightSidebarEventKind.SetWidth, width: next });
        restore();
      },
      cancel: () => {
        restore();
        handle.setAttribute("aria-valuenow", String(start));
      },
    };
  });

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

  if (!available) {
    return null;
  }
  const isOpen = state.phase !== RightSidebarPhase.Closed;
  const width = clampWidth(state.width, window.innerWidth);
  // One frame for every state, so its width animates with the left sidebar's tokens (none while the edge is dragged, see `data-resizing`, or under reduced motion) and ends at 0 when closed.
  const frame = (children: ReactNode) => (
    <div data-slot="right-sidebar-frame" data-state={state.phase} style={{ [RIGHT_WIDTH_VARIABLE]: `${width}px`, width: isOpen ? `var(${RIGHT_WIDTH_VARIABLE})` : 0 } as CSSProperties} className={cn("relative flex min-h-0 shrink-0", sidebarWidthMotion(isOpen))}>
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

  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    const next = event.key === "ArrowLeft" ? width + KEY_STEP : event.key === "ArrowRight" ? width - KEY_STEP : event.key === "Home" ? SIDEBAR_MIN : event.key === "End" ? SIDEBAR_MAX : null;
    if (next !== null) {
      event.preventDefault();
      dispatchRightSidebar({ kind: RightSidebarEventKind.SetWidth, width: next });
    }
  };

  return frame(
    <>
      <div data-slot="right-sidebar-clip" className="flex min-h-0 w-full overflow-hidden">
        <aside aria-label="Right sidebar" data-surface="sidebar-right" style={{ width: `var(${RIGHT_WIDTH_VARIABLE})` }} className="flex shrink-0 flex-col border-l bg-background">
          <div data-slot="right-sidebar-header" {...dragRegionProps(windowFrame, "deep")} className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-1">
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
            <WindowControlsSpace className="-mr-1" />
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
        {...drag}
        onDoubleClick={() => dispatchRightSidebar({ kind: RightSidebarEventKind.ResetWidth })}
        onKeyDown={onKey}
      />
    </>,
  );
}
