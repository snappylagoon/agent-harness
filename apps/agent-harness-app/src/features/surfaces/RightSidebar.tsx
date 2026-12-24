import { CircleDotIcon, FolderTreeIcon, GitBranchIcon, ScanSearchIcon, UsersIcon } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useEffect, useMemo } from "react";

import { sidebarResizeHandleClass, sidebarWidthMotion } from "@/components/SidebarToggleIcon";
import { cn } from "cn";
import { useHashPath } from "../../router/Router";
import { useSidebarEntries } from "../../slots/Entries";
import { SlotEntry } from "../../slots/Slot";
import { FileExplorer } from "../files/FileExplorer";
import { useFocusedWorkspaceSession } from "../navigation/WorkspaceNavigation";
import { TooltipGroup } from "../sidebar/Tip";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { GitPanel } from "../git/GitPanel";
import { InspectPanel } from "../inspect/InspectPanel";
import { IssuesPanel } from "../issues/IssuesPanel";
import { useLocalization } from "@agent-harness/i18n/react";
import { ChildSessionsTable } from "../workspaces/ChildSessionsTable";
import { RIGHT_WIDTH_VARIABLE, KEY_STEP, SIDEBAR_MAX, SIDEBAR_MIN, clampWidth, sidebarEntryKey } from "./Geometry";
import { GIT_TAB, INSPECT_TAB, ISSUES_TAB, NO_TAB, RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, getRightSidebar, isRightSidebarKey, setRightSidebarAvailable, setRightSidebarTab, useRightSidebar } from "./RightSidebarState";
import { WindowControlsSpace } from "../shell/WindowControls";
import { dragRegionProps } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";
import { RightSidebarTabs } from "./RightSidebarTabs";
import { RightSidebarToggle, RightSidebarToggleSite } from "./RightSidebarToggle";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
import { useResizeDrag } from "../../lib/useResizeDrag";


const FILES_TAB = "builtin:files";
const CHILD_SESSIONS_TAB = "builtin:child-sessions";
const GIT_TAB_LABEL = "Git branches & workspaces";
const INSPECT_TAB_LABEL = "Inspect";

export function RightSidebar() {
  const windowFrame = useWindowFrame();
  const { engine } = useLocalization();
  probeCount(ProbeCounter.RightSidebarRender);
  useHashPath();
  const sessionId = useFocusedWorkspaceSession();
  const projectId = useSidebarProject();
  const ctx = useMemo(() => ({ ...(sessionId === undefined ? {} : { sessionId }), ...(projectId === null ? {} : { projectId }) }), [sessionId, projectId]);
  const entries = useSidebarEntries(ctx);
  const { state, tab } = useRightSidebar();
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
      if (aside === null || !aside.isConnected) return;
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
  const frame = (children: ReactNode) => (
    <div data-slot="right-sidebar-frame" data-state={state.phase} style={{ [RIGHT_WIDTH_VARIABLE]: `${width}px`, width: isOpen ? `var(${RIGHT_WIDTH_VARIABLE})` : 0 } as CSSProperties} className={cn("relative flex min-h-0 shrink-0", sidebarWidthMotion(isOpen))}>
      {children}
    </div>
  );
  if (!isOpen) {
    return frame(null);
  }
  const withChildren = withFiles && sessionId !== undefined;
  const found = entries.find((entry) => entry.id === tab);
  const gitActive = withFiles && tab === GIT_TAB;
  const issuesActive = withFiles && tab === ISSUES_TAB;
  const inspectActive = sessionId !== undefined && tab === INSPECT_TAB;
  const childrenActive = withChildren && tab === CHILD_SESSIONS_TAB;
  const filesActive = withFiles && !gitActive && !issuesActive && !inspectActive && !childrenActive && (tab === FILES_TAB || found === undefined);
  const active = filesActive || gitActive || issuesActive || inspectActive || childrenActive ? null : (found ?? entries[0]!);

  const icons = "size-4";
  const tabs = [
    ...(withFiles ? [
      { id: FILES_TAB, label: "Files", icon: <FolderTreeIcon aria-hidden className={icons} /> },
      { id: GIT_TAB, label: GIT_TAB_LABEL, icon: <GitBranchIcon aria-hidden className={icons} /> },
      { id: ISSUES_TAB, label: engine.t("app.issues.tab"), icon: <CircleDotIcon aria-hidden className={icons} /> },
    ] : []),
    ...(sessionId !== undefined ? [{ id: INSPECT_TAB, label: INSPECT_TAB_LABEL, icon: <ScanSearchIcon aria-hidden className={icons} /> }] : []),
    ...(withChildren ? [{ id: CHILD_SESSIONS_TAB, label: "Child sessions", icon: <UsersIcon aria-hidden className={icons} /> }] : []),
    ...entries.map((entry) => ({ id: entry.id, label: entry.label ?? entry.id })),
  ];
  const showTabs = tabs.length > 1 || withFiles;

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
            <TooltipGroup>
              {showTabs ? (
                <RightSidebarTabs tabs={tabs} activeId={filesActive ? FILES_TAB : (active?.id ?? (tab === NO_TAB ? FILES_TAB : tab))} onSelect={setRightSidebarTab} />
              ) : (
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={tabs[0]?.label}>{tabs[0]?.label}</span>
              )}
              <RightSidebarToggle site={RightSidebarToggleSite.Column} />
            </TooltipGroup>
            <WindowControlsSpace className="-mr-1" />
          </div>
          <TooltipGroup>
            <div data-slot="right-sidebar-body" className="flex min-h-0 flex-1 flex-col">
              {gitActive ? (
                <div role="tabpanel" aria-label={GIT_TAB_LABEL} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <GitPanel key={projectId} projectId={projectId!} sessionId={sessionId} />
                </div>
              ) : issuesActive ? (
                <div role="tabpanel" aria-label={engine.t("app.issues.tab")} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <IssuesPanel key={projectId} projectId={projectId!} sessionId={sessionId} />
                </div>
              ) : inspectActive ? (
                <div role="tabpanel" aria-label={INSPECT_TAB_LABEL} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <InspectPanel key={sessionId} sessionId={sessionId!} />
                </div>
              ) : childrenActive ? (
                <div role="tabpanel" aria-label="Child sessions" className="min-h-0 flex-1 overflow-auto">
                  <ChildSessionsTable key={sessionId} projectId={projectId!} sessionId={sessionId!} />
                </div>
              ) : active === null ? (
                <div role="tabpanel" aria-label="Files" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <FileExplorer key={`${projectId}:${sessionId ?? ""}`} projectId={projectId!} {...(sessionId === undefined ? {} : { sessionId })} />
                </div>
              ) : (
                <div role={showTabs ? "tabpanel" : undefined} className="min-h-0 flex-1 overflow-auto px-1 py-3">
                  <SlotEntry key={sidebarEntryKey(active.id, ctx)} entry={active} ctx={ctx} position={{ index: 0, count: 1 }} />
                </div>
              )}
            </div>
          </TooltipGroup>
        </aside>
      </div>
      { }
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
