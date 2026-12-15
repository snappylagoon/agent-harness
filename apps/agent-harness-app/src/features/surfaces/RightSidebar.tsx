import { FolderTreeIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { SidebarSide, SidebarToggleIcon, sidebarWidthMotion } from "@/components/SidebarToggleIcon";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { usePluginState } from "../../lib/PluginState";
import { useHashPath } from "../../router/Router";
import { useSidebarEntries } from "../../slots/Entries";
import { SlotEntry } from "../../slots/Slot";
import { FileExplorer } from "../files/FileExplorer";
import { useResolvedSession } from "../navigation/WorkspaceNavigation";
import { useSidebarProject } from "../sidebar/CurrentProject";
import { KEY_STEP, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, clampWidth, sidebarEntryKey } from "./Geometry";

// The right column (slot `app.sidebar.right`): a collapsible, resizable column on the window's right edge beside every screen that has a session or a
// project. Each entry is a tab, and a project adds the built-in Files tab (the file explorer) first. The column exists when there is a tab: with no project and
// no plugin entry the window is unchanged. Open state, width and the
// active tab are kept through the plugin state (`app` / `sidebar-right`) and come back after a route change and a reload.

type Saved = { readonly open: boolean; readonly width: number; readonly tab: string | null };

const OWNER = "app";
const KEY = "sidebar-right";
/** The id of the built-in Files tab in the saved state; a plugin entry id never has this shape. */
const FILES_TAB = "builtin:files";
const FRESH: Saved = { open: true, width: SIDEBAR_DEFAULT, tab: null };

/** What was saved, read defensively: anything that is not the expected shape falls back to the default for that field. */
function normalize(raw: unknown): Saved {
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    open: typeof value["open"] === "boolean" ? value["open"] : FRESH.open,
    width: typeof value["width"] === "number" ? value["width"] : FRESH.width,
    tab: typeof value["tab"] === "string" ? value["tab"] : null,
  };
}

export function RightSidebar() {
  const path = useHashPath();
  const sessionId = useResolvedSession();
  const projectId = useSidebarProject();
  const ctx = useMemo(() => ({ ...(sessionId === undefined ? {} : { sessionId }), ...(projectId === null ? {} : { projectId }) }), [sessionId, projectId]);
  const entries = useSidebarEntries(ctx);
  const [raw, save] = usePluginState<Saved>(OWNER, KEY, FRESH);
  const saved = normalize(raw);
  const [live, setLive] = useState<number | null>(null);
  const last = useRef(saved.width);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  const withFiles = projectId !== null;
  if ((entries.length === 0 && !withFiles) || (sessionId === undefined && projectId === null)) {
    return null;
  }
  const commit = (next: Partial<Saved>): void => save({ ...saved, ...next });
  // One frame for both states, so its width animates with the left sidebar's tokens (none while the edge is dragged or under reduced motion).
  const frame = (children: ReactNode, frameWidth: string | number) => (
    <div data-slot="right-sidebar-frame" style={{ width: frameWidth }} className={cn("flex min-h-0 shrink-0 overflow-hidden", live === null && sidebarWidthMotion(saved.open))}>
      {children}
    </div>
  );
  if (!saved.open) {
    return frame(
      <div className="flex w-(--chrome-height) shrink-0 flex-col items-center border-l" data-surface="sidebar-right-closed">
        <div className="flex h-(--chrome-height) shrink-0 items-center">
          <Button type="button" variant="ghost" size="icon-sm" className="size-(--chrome-control-height) shrink-0" aria-label="Show the right sidebar" aria-expanded={false} onClick={() => commit({ open: true })}>
            <SidebarToggleIcon side={SidebarSide.Right} open={saved.open} />
          </Button>
        </div>
      </div>,
      "var(--chrome-height)",
    );
  }
  const width = clampWidth(live ?? saved.width, window.innerWidth);
  const tabCount = entries.length + (withFiles ? 1 : 0);
  const found = entries.find((entry) => entry.id === saved.tab);
  const filesActive = withFiles && (saved.tab === FILES_TAB || found === undefined);
  const active = filesActive ? null : (found ?? entries[0]!);

  const startDrag = (event: PointerEvent<HTMLElement>): void => {
    event.preventDefault();
    const move = (moved: globalThis.PointerEvent): void => {
      last.current = clampWidth(window.innerWidth - moved.clientX, window.innerWidth);
      setLive(last.current);
    };
    const end = (): void => {
      stopDrag.current?.();
      commit({ width: last.current });
      setLive(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    stopDrag.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      stopDrag.current = null;
    };
  };
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    const next = event.key === "ArrowLeft" ? width + KEY_STEP : event.key === "ArrowRight" ? width - KEY_STEP : event.key === "Home" ? SIDEBAR_MIN : event.key === "End" ? SIDEBAR_MAX : null;
    if (next !== null) {
      event.preventDefault();
      commit({ width: clampWidth(next, window.innerWidth) });
    }
  };

  return frame(
    <aside aria-label="Right sidebar" data-surface="sidebar-right" style={{ width }} className="relative flex shrink-0 flex-col border-l bg-background">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the right sidebar"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={startDrag}
        onKeyDown={onKey}
        className="absolute inset-y-0 -left-2 z-10 w-4 cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 hover:after:bg-border focus-visible:after:bg-ring"
      />
      <div data-slot="right-sidebar-header" className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-1">
        {tabCount > 1 || withFiles ? (
          <div role="tablist" aria-label="Right sidebar tabs" className="app-tabs h-full flex-1 [--tab-strip-background:transparent]">
            {withFiles ? (
              <button type="button" role="tab" className="app-tab" aria-label="Files" title="Files" aria-selected={filesActive} onClick={() => commit({ tab: FILES_TAB })}>
                <FolderTreeIcon className="size-4" />
              </button>
            ) : null}
            {entries.map((entry) => (
              <button key={entry.id} type="button" role="tab" className="app-tab" aria-selected={entry.id === active?.id} onClick={() => commit({ tab: entry.id })}>
                {entry.label ?? entry.id}
              </button>
            ))}
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={active!.label ?? active!.id}>{active!.label ?? active!.id}</span>
        )}
        <Button type="button" variant="ghost" size="icon-sm" className="size-(--chrome-control-height) shrink-0 aria-expanded:bg-transparent aria-expanded:hover:bg-muted" aria-label="Hide the right sidebar" aria-expanded onClick={() => commit({ open: false })}>
          <SidebarToggleIcon side={SidebarSide.Right} open={saved.open} />
        </Button>
      </div>
      {active === null ? (
        <div role="tabpanel" aria-label="Files" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <FileExplorer key={projectId} projectId={projectId!} />
        </div>
      ) : (
        <div role={tabCount > 1 || withFiles ? "tabpanel" : undefined} className="min-h-0 flex-1 overflow-auto px-1 py-3">
          <SlotEntry key={sidebarEntryKey(active.id, ctx)} entry={active} ctx={ctx} position={{ index: 0, count: 1 }} />
        </div>
      )}
    </aside>,
    width,
  );
}
