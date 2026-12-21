import { SidebarSide, SidebarToggleIcon } from "@/components/SidebarToggleIcon";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { WINDOW_CONTROLS_WIDTH, WINDOW_DRAG_GUTTER } from "../shell/WindowControls";
import { WindowFrameKind } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";
import { RIGHT_SIDEBAR_CHORD } from "../layout/Keymap";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, useRightSidebar } from "./RightSidebarState";

export const RightSidebarToggleSite = { Column: "column", Main: "main" } as const;
export type RightSidebarToggleSite = (typeof RightSidebarToggleSite)[keyof typeof RightSidebarToggleSite];

export const rightToggleDraws = (site: RightSidebarToggleSite, sidebar: { readonly open: boolean; readonly available: boolean }): boolean => sidebar.available && sidebar.open === (site === RightSidebarToggleSite.Column);

export function RightSidebarToggleOverlay() {
  const { state, available } = useRightSidebar();
  const frame = useWindowFrame();
  return rightToggleDraws(RightSidebarToggleSite.Main, { open: state.phase !== RightSidebarPhase.Closed, available }) ? (
    <div data-workspace-right-control style={frame.kind === WindowFrameKind.Custom ? { right: `calc(${WINDOW_CONTROLS_WIDTH} + ${WINDOW_DRAG_GUTTER})` } : undefined} className="absolute right-0 top-0 z-10 flex h-(--chrome-height) w-(--chrome-height) items-center justify-center">
      <RightSidebarToggle site={RightSidebarToggleSite.Main} />
    </div>
  ) : null;
}

export function RightSidebarToggle({ site, className }: { site: RightSidebarToggleSite; className?: string }) {
  const { state, available } = useRightSidebar();
  const isOpen = state.phase !== RightSidebarPhase.Closed;
  if (!rightToggleDraws(site, { open: isOpen, available })) {
    return null;
  }
  const button = (
    <Tip label={`Toggle right sidebar (${RIGHT_SIDEBAR_CHORD})`} side="bottom" align="end">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-right-sidebar-toggle={site}
        className={cn("size-(--chrome-control-height) shrink-0 aria-expanded:bg-transparent aria-expanded:hover:bg-muted", className)}
        aria-label={isOpen ? "Hide the right sidebar" : "Show the right sidebar"}
        aria-expanded={isOpen}
        onClick={() => dispatchRightSidebar({ kind: RightSidebarEventKind.Toggle })}
      >
        <SidebarToggleIcon side={SidebarSide.Right} open={isOpen} />
      </Button>
    </Tip>
  );
  return site === RightSidebarToggleSite.Main ? <TooltipGroup>{button}</TooltipGroup> : button;
}
