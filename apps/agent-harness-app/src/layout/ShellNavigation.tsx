import { FolderClosed, MessageCircle, SettingsIcon, SquarePenIcon } from "lucide-react";
import type { ReactElement } from "react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { RAIL_COLLAPSED_WIDTH, RAIL_EXPANDED_WIDTH, clampRailWidth, railWidthAfterKey, readRailWidth, saveRailWidth } from "@/components/ui/lib/shell-navigation-width";
import { useSidebar } from "@/components/ui/sidebar";
import { CHATS_PATH, GLOBAL_WORKSPACE, PROJECTS_PATH, newSessionPath } from "../features/navigation/Routes";
import { useResolvedWorkspace, useWorkspaceNavigation } from "../features/navigation/WorkspaceNavigation";
import { InboxButton } from "../features/notifications/Inbox";
import { focusComposer } from "../features/sidebar/FocusComposer";
import { Tip, TooltipGroup } from "../features/sidebar/Tip";
import type { RouteDef } from "../router/Router";
import { Link, matchRoute, navigate, useHashPath } from "../router/Router";

const controlClass = "flex h-(--chrome-control-height) w-full shrink-0 items-center rounded-lg text-sm text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-current:bg-sidebar-accent aria-current:text-sidebar-accent-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground";
const iconClass = "flex size-(--chrome-control-height) shrink-0 items-center justify-center [&>svg]:size-4";
const rowClass = "flex h-(--chrome-height) shrink-0 items-center px-1";

/** Global shell navigation; its label width is independent of the content sidebar. */
export function ShellNavigation({ routes, home, width, onWidthChange }: { routes: readonly RouteDef[]; home: string; width: number; onWidthChange: (width: number) => void }) {
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const workspace = useResolvedWorkspace();
  const navigation = useWorkspaceNavigation();
  const path = useHashPath();
  const ownSidebar = matchRoute(routes, path)?.route.sidebar !== undefined;
  const shownWidth = isMobile ? RAIL_COLLAPSED_WIDTH : clampRailWidth(width);
  const expanded = shownWidth === RAIL_EXPANDED_WIDTH;
  const drag = useRef<{ x: number; width: number } | null>(null);
  const tip = (label: string, control: ReactElement) => expanded ? control : <Tip label={label} side="right">{control}</Tip>;
  const label = (text: string) => expanded ? <span className="whitespace-nowrap pr-2">{text}</span> : null;
  const settings = routes.find((route) => route.id === "settings");
  const finishDrag = (element: HTMLDivElement, pointerId: number, cancel: boolean) => {
    const start = drag.current;
    drag.current = null;
    if (cancel && start !== null) onWidthChange(start.width);
    try { element.releasePointerCapture(pointerId); } catch { /* capture may already be released */ }
  };

  return (
    <TooltipGroup>
      <nav aria-label="Shell" data-slot="shell-navigation" data-expanded={expanded} className="relative z-20 flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground" style={{ width: shownWidth }}>
        <header className={rowClass}>
          {tip("Home", <Link to={home} aria-label="Home" onClick={() => setOpenMobile(false)} className={controlClass}><span className={`${iconClass} text-xs font-semibold`} aria-hidden="true">AH</span>{label("Home")}</Link>)}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-1 px-1">
          {tip("New session", <Link to={newSessionPath(workspace?.scope ?? GLOBAL_WORKSPACE)} aria-label="New session" onClick={() => { setOpenMobile(false); focusComposer(); }} className={controlClass}><span className={iconClass}><SquarePenIcon aria-hidden="true" /></span>{label("New session")}</Link>)}
          {[{ path: CHATS_PATH, label: "Chats", Icon: MessageCircle }, { path: PROJECTS_PATH, label: "Projects", Icon: FolderClosed }].map((one) => {
            const Icon = one.Icon;
            return <div key={one.path}>{tip(one.label, <Button variant="ghost" aria-label={one.label} aria-pressed={navigation?.state.phase === "ready" && (navigation.state.target === one.path || navigation.state.target.startsWith(`${one.path}/`) || navigation.state.target.startsWith(`${one.path}?`))} className={`${controlClass} justify-start gap-0 border-0 p-0`} onClick={() => {
              navigate(one.path);
              if (isMobile) setOpenMobile(true); else setOpen(true);
            }}><span className={iconClass}><Icon aria-hidden="true" /></span>{label(one.label)}</Button>)}</div>;
          })}
        </div>
        <footer className="flex shrink-0 flex-col">
          <div className={rowClass}><InboxButton expanded={expanded} /></div>
          {settings === undefined ? null : <div className={rowClass}>{tip("Settings", <Link to={settings.path} aria-label="Settings" aria-current={matchRoute(routes, path)?.route.id === settings.id ? "page" : undefined} onClick={() => setOpenMobile(false)} className={controlClass}><span className={iconClass}><SettingsIcon aria-hidden="true" /></span>{label("Settings")}</Link>)}</div>}
        </footer>
        {isMobile ? null : <div role="separator" aria-label="Resize shell navigation" aria-orientation="vertical" aria-valuemin={RAIL_COLLAPSED_WIDTH} aria-valuemax={RAIL_EXPANDED_WIDTH} aria-valuenow={shownWidth} aria-valuetext={expanded ? `Labels shown, ${shownWidth} pixels` : "Icons only, 40 pixels"} tabIndex={0} data-slot="shell-navigation-resize" className="absolute inset-y-0 -right-1 z-30 w-2 touch-none cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-sidebar-border hover:after:bg-sidebar-ring focus-visible:after:bg-sidebar-ring" onKeyDown={(event) => {
          const next = railWidthAfterKey(width, event.key);
          if (next !== null) { event.preventDefault(); onWidthChange(next); }
        }} onDoubleClick={() => onWidthChange(RAIL_COLLAPSED_WIDTH)} onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus();
          drag.current = { x: event.clientX, width: shownWidth };
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* test DOM */ }
        }} onPointerMove={(event) => {
          if (drag.current !== null) onWidthChange(clampRailWidth(drag.current.width + event.clientX - drag.current.x));
        }} onPointerUp={(event) => finishDrag(event.currentTarget, event.pointerId, false)} onPointerCancel={(event) => finishDrag(event.currentTarget, event.pointerId, true)} onLostPointerCapture={() => { drag.current = null; }} />}
      </nav>
    </TooltipGroup>
  );
}

export function useShellNavigationWidth() {
  const [width, setWidth] = useState(readRailWidth);
  return [width, (next: number) => { const safe = clampRailWidth(next); setWidth(safe); saveRailWidth(safe); }] as const;
}
