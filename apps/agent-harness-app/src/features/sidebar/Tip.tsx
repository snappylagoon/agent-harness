import type { ReactElement, ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export type TipSide = "top" | "right" | "bottom" | "left";
export type TipAlign = "start" | "center" | "end";

/** How long a lone tooltip waits before it opens (Base UI's own default). */
const OPEN_DELAY_MS = 600;
/** After one tooltip of a group closes, a neighbour opens at once for this long. */
const GROUP_TIMEOUT_MS = 400;

/**
 * A row of icon buttons whose tooltips behave like a native toolbar: while one tooltip is showing, a neighbour's opens with no delay;
 * after the pointer leaves the row, the normal delay is back. The one home of that rule: wrap the `Tip`s of a group in it.
 */
export function TooltipGroup({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider delay={OPEN_DELAY_MS} timeout={GROUP_TIMEOUT_MS}>
      {children}
    </TooltipProvider>
  );
}

/** A tooltip on one control (an icon button, a link, a truncated title). The control keeps its own aria-label: the tooltip is for the eye. */
export function Tip({ label, side = "top", align = "center", children }: { label: string; side?: TipSide; align?: TipAlign; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} align={align}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
