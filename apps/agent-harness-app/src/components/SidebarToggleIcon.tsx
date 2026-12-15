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
