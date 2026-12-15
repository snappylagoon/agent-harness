import { SidebarSide, SidebarToggleIcon } from "@/components/SidebarToggleIcon";
import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { RIGHT_SIDEBAR_CHORD } from "../layout/Keymap";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { RightSidebarEventKind, RightSidebarPhase, dispatchRightSidebar, useRightSidebar } from "./RightSidebarState";

/** Where a toggle sits: in the column's own header (shown while it is open) or in the main area's header (shown while it is closed, as the column takes no room then). */
export const RightSidebarToggleSite = { Column: "column", Main: "main" } as const;
export type RightSidebarToggleSite = (typeof RightSidebarToggleSite)[keyof typeof RightSidebarToggleSite];

/** The right sidebar's toggle, with the left one's tooltip style and the shortcut in it. It draws nothing when there is no column or the other site shows it. */
export function RightSidebarToggle({ site, className }: { site: RightSidebarToggleSite; className?: string }) {
  const { state, available } = useRightSidebar();
  const isOpen = state.phase !== RightSidebarPhase.Closed;
  if (!available || isOpen !== (site === RightSidebarToggleSite.Column)) {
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
