import { SidebarSide, SidebarToggleIcon } from "@/components/SidebarToggleIcon";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { WINDOW_CONTROLS_WIDTH, WINDOW_DRAG_GUTTER } from "../shell/WindowControls";
import { WindowFrameKind } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";
import { RIGHT_SIDEBAR_CHORD } from "../layout/Keymap";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, useRightSidebar } from "./RightSidebarState";

/** Where a toggle sits: in the column's own header (shown while it is open) or in the main area's header (shown while it is closed, as the column takes no room then). */
export const RightSidebarToggleSite = { Column: "column", Main: "main" } as const;
export type RightSidebarToggleSite = (typeof RightSidebarToggleSite)[keyof typeof RightSidebarToggleSite];

/** Whether the toggle of `site` draws anything: there is a column, and the other site is not the one showing it. Whatever is placed over the main header for it must exist only while this holds. */
export const rightToggleDraws = (site: RightSidebarToggleSite, sidebar: { readonly open: boolean; readonly available: boolean }): boolean => sidebar.available && sidebar.open === (site === RightSidebarToggleSite.Column);

/** The box that holds the main header's right toggle, laid over the end of the tab strip. It is rendered only while the toggle draws: an empty box would still take the pointer and cover the strip's "+". */
export function RightSidebarToggleOverlay() {
  const { state, available } = useRightSidebar();
  const frame = useWindowFrame();
  return rightToggleDraws(RightSidebarToggleSite.Main, { open: state.phase !== RightSidebarPhase.Closed, available }) ? (
    <div data-workspace-right-control style={frame.kind === WindowFrameKind.Custom ? { right: `calc(${WINDOW_CONTROLS_WIDTH} + ${WINDOW_DRAG_GUTTER})` } : undefined} className="absolute right-0 top-0 z-10 flex h-(--chrome-height) w-(--chrome-height) items-center justify-center">
      <RightSidebarToggle site={RightSidebarToggleSite.Main} />
    </div>
  ) : null;
}

/** The right sidebar's toggle, with the left one's tooltip style and the shortcut in it. It draws nothing when there is no column or the other site shows it. */
export function RightSidebarToggle({ site, className }: { site: RightSidebarToggleSite; className?: string }) {
  const { state, available } = useRightSidebar();
  const isOpen = state.phase !== RightSidebarPhase.Closed;
  if (!rightToggleDraws(site, { open: isOpen, available })) {
    return null;
  }
  return (
    <TooltipGroup>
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
    </TooltipGroup>
  );
}
