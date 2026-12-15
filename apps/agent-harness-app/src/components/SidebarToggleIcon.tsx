import { PanelLeftIcon, PanelLeftOpenIcon, PanelRightIcon, PanelRightOpenIcon } from "lucide-react";

// The icon of a sidebar toggle is derived from the sidebar's open state: closed, the panel icon whose chevron points the way the sidebar will open; open, the
// plain panel icon with no chevron.

export const SidebarSide = { Left: "left", Right: "right" } as const;
export type SidebarSide = (typeof SidebarSide)[keyof typeof SidebarSide];

const ICONS = {
  [SidebarSide.Left]: { open: PanelLeftIcon, closed: PanelLeftOpenIcon },
  [SidebarSide.Right]: { open: PanelRightIcon, closed: PanelRightOpenIcon },
} as const;

export function SidebarToggleIcon({ side, open }: { readonly side: SidebarSide; readonly open: boolean }) {
  const Icon = ICONS[side][open ? "open" : "closed"];
  return <Icon />;
}

/** The width motion of a sidebar, the tokens of the left one (`--sidebar-*-duration` and `-ease` in theme/tokens.css); none under reduced motion. */
export const sidebarWidthMotion = (open: boolean): string =>
  open
    ? "transition-[width] duration-(--sidebar-open-duration) ease-(--sidebar-open-ease) motion-reduce:transition-none"
    : "transition-[width] duration-(--sidebar-close-duration) ease-(--sidebar-close-ease) motion-reduce:transition-none";

/** The resize handle of a sidebar edge, left or right: a 16px hit area (half each side of the edge) with a 2px line shown on hover, focus and while dragging. The caller adds its side. */
export const sidebarResizeHandleClass =
  "absolute inset-y-0 z-20 hidden w-4 touch-none cursor-col-resize outline-none transition-colors after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] after:-translate-x-1/2 hover:after:bg-sidebar-ring focus-visible:after:bg-sidebar-ring sm:flex ltr:-translate-x-1/2 rtl:-translate-x-1/2 [[data-resizing]_&]:after:bg-sidebar-ring";
