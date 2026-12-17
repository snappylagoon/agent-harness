import { useLocalization } from "@agent-harness/i18n/react";
import { Layers2Icon, MessageCircle, SettingsIcon, SquarePenIcon } from "lucide-react";
import type { ReactElement } from "react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { RAIL_COLLAPSED_WIDTH, RAIL_EXPANDED_WIDTH, clampRailWidth, railWidthAfterKey, readRailWidth, saveRailWidth } from "@/components/ui/lib/shell-navigation-width";
import { useSidebar } from "@/components/ui/sidebar";
import { CHATS_PATH, GLOBAL_WORKSPACE, PROJECTS_PATH } from "../features/navigation/Routes";
import { newSessionLabelId, newSessionPlan } from "../features/navigation/NewSession";
import { useResolvedWorkspace, useWorkspaceNavigation } from "../features/navigation/WorkspaceNavigation";
import { AppMenu } from "../features/shell/AppMenu";
import { InboxButton } from "../features/notifications/Inbox";
import { focusComposer } from "../features/sidebar/FocusComposer";
import { Tip, TooltipGroup } from "../features/sidebar/Tip";
import type { RouteDef } from "../router/Router";
import { dragRegionProps } from "../features/shell/WindowFrame";
import { useWindowFrame } from "../features/shell/WindowFrameState";
import { keepSheetForNextArrivalAt } from "./SheetKeep";
import { Link, matchRoute, navigate, useHashPath } from "../router/Router";
import { ResizeHoldKind } from "../lib/ResizeHold";
import { useResizeDrag } from "../lib/useResizeDrag";

const controlClass = "flex h-(--chrome-control-height) w-full shrink-0 items-center rounded-lg text-sm text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-current:bg-sidebar-accent aria-current:text-sidebar-accent-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground";
const iconClass = "flex size-(--chrome-control-height) shrink-0 items-center justify-center [&>svg]:size-4";
const rowClass = "flex h-(--chrome-height) shrink-0 items-center px-1";

/** Global shell navigation; its label width is independent of the content sidebar. */
export function ShellNavigation({ routes, home, width, onWidthChange }: { routes: readonly RouteDef[]; home: string; width: number; onWidthChange: (width: number) => void }) {
  const { engine } = useLocalization();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const frame = useWindowFrame();
  const workspace = useResolvedWorkspace();
  const navigation = useWorkspaceNavigation();
  const path = useHashPath();
  const ownSidebar = matchRoute(routes, path)?.route.sidebar !== undefined;
  const shownWidth = isMobile ? RAIL_COLLAPSED_WIDTH : clampRailWidth(width);
  const expanded = shownWidth === RAIL_EXPANDED_WIDTH;
  // A drag follows the pointer with no easing (`data-dragging`, set on the node, not as state); any other change of width (double click, keys) eases: slower to open than to close.
  // The rail has two widths, so the width changes only where the pointer crosses the midpoint: `resize` runs once per frame and commits only a change.
  const drag = useResizeDrag((event) => {
    event.preventDefault();
    event.currentTarget.focus();
    const nav = event.currentTarget.closest<HTMLElement>("[data-slot=shell-navigation]");
    const startX = event.clientX;
    const start = shownWidth;
    let shown: number = start;
    const show = (next: number): void => {
      if (next !== shown) {
        shown = next;
        onWidthChange(next);
      }
    };
    nav?.setAttribute("data-dragging", "true");
    // The attribute stays one frame past the end, so the width the end commits is not eased towards.
    const release = (): void => void requestAnimationFrame(() => nav?.setAttribute("data-dragging", "false"));
    return {
      resize: (x) => show(clampRailWidth(start + x - startX)),
      finish: (x) => {
        show(clampRailWidth(start + x - startX));
        release();
      },
      cancel: () => {
        show(start);
        release();
      },
    };
  }, { kind: ResizeHoldKind.Center });
  const newSession = newSessionPlan(workspace?.scope ?? GLOBAL_WORKSPACE, navigation?.state.target ?? null);
  const newSessionLabel = engine.t(newSessionLabelId(newSession.kind));
  const tip = (label: string, control: ReactElement) => expanded ? control : <Tip label={label} side="right">{control}</Tip>;
  const label = (text: string) => expanded ? <span className="min-w-0 truncate pr-2" title={text}>{text}</span> : null;
  const settings = routes.find((route) => route.id === "settings");

  return (
    <TooltipGroup>
      <nav aria-label={engine.t("app.shell.navigation")} data-slot="shell-navigation" data-expanded={expanded} data-dragging="false" className="relative z-20 flex h-full shrink-0 flex-col bg-sidebar text-sidebar-foreground transition-[width] duration-(--sidebar-open-duration) ease-(--sidebar-open-ease) data-[expanded=false]:duration-(--sidebar-close-duration) data-[expanded=false]:ease-(--sidebar-close-ease) data-[dragging=true]:transition-none motion-reduce:transition-none" style={{ width: shownWidth }}>
        <header className={rowClass} {...dragRegionProps(frame)}>
          {tip(engine.t("app.shell.home"), <Link to={home} aria-label={engine.t("app.shell.home")} onClick={() => setOpenMobile(false)} className={controlClass}><span className={`${iconClass} text-xs font-semibold`} aria-hidden="true">AH</span>{label(engine.t("app.shell.home"))}</Link>)}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-1 px-1">
          {tip(newSessionLabel, <Link to={newSession.path} aria-label={newSessionLabel} data-new-session={newSession.kind} onClick={() => { setOpenMobile(false); focusComposer(); }} className={controlClass}><span className={iconClass}><SquarePenIcon aria-hidden="true" /></span>{label(newSessionLabel)}</Link>)}
          {[{ path: CHATS_PATH, label: engine.t("app.shell.chats"), Icon: MessageCircle }, { path: PROJECTS_PATH, label: engine.t("app.shell.projects"), Icon: Layers2Icon }].map((one) => {
            const Icon = one.Icon;
            return <div key={one.path}>{tip(one.label, <Button variant="ghost" aria-label={one.label} aria-pressed={navigation?.state.phase === "ready" && (navigation.state.target === one.path || navigation.state.target.startsWith(`${one.path}/`) || navigation.state.target.startsWith(`${one.path}?`))} className={`${controlClass} justify-start gap-0 border-0 p-0`} onClick={() => {
              if (isMobile) keepSheetForNextArrivalAt(one.path);
              navigate(one.path);
              if (isMobile) setOpenMobile(true); else setOpen(true);
            }}><span className={iconClass}><Icon aria-hidden="true" /></span>{label(one.label)}</Button>)}</div>;
          })}
        </div>
        <footer className="flex shrink-0 flex-col">
          <div className={rowClass}><AppMenu className="size-(--chrome-control-height) text-muted-foreground" /></div>
          <div className={rowClass}><InboxButton expanded={expanded} /></div>
          {settings === undefined ? null : <div className={rowClass}>{tip(engine.t("app.shell.settings"), <Link to={settings.path} aria-label={engine.t("app.shell.settings")} aria-current={matchRoute(routes, path)?.route.id === settings.id ? "page" : undefined} onClick={() => setOpenMobile(false)} className={controlClass}><span className={iconClass}><SettingsIcon aria-hidden="true" /></span>{label(engine.t("app.shell.settings"))}</Link>)}</div>}
        </footer>
        {isMobile ? null : <div role="separator" aria-label={engine.t("app.shell.resize")} aria-orientation="vertical" aria-valuemin={RAIL_COLLAPSED_WIDTH} aria-valuemax={RAIL_EXPANDED_WIDTH} aria-valuenow={shownWidth} aria-valuetext={expanded ? engine.t("app.shell.labelsShown", { pixels: shownWidth }) : engine.t("app.shell.iconsOnly", { pixels: shownWidth })} tabIndex={0} data-slot="shell-navigation-resize" className="absolute inset-y-0 -right-2 z-30 w-4 touch-none cursor-col-resize outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:bg-sidebar-border hover:after:bg-sidebar-ring focus-visible:after:bg-sidebar-ring" onKeyDown={(event) => {
          const next = railWidthAfterKey(width, event.key);
          if (next !== null) { event.preventDefault(); onWidthChange(next); }
        }} onDoubleClick={() => onWidthChange(RAIL_COLLAPSED_WIDTH)} {...drag} />}
      </nav>
    </TooltipGroup>
  );
}

export function useShellNavigationWidth() {
  const [width, setWidth] = useState(readRailWidth);
  return [width, (next: number) => { const safe = clampRailWidth(next); setWidth(safe); saveRailWidth(safe); }] as const;
}
