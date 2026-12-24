import type { ReactElement, ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export type TipSide = "top" | "right" | "bottom" | "left";
export type TipAlign = "start" | "center" | "end";

const OPEN_DELAY_MS = 600;
const GROUP_TIMEOUT_MS = 400;

export function TooltipGroup({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider delay={OPEN_DELAY_MS} timeout={GROUP_TIMEOUT_MS}>
      {children}
    </TooltipProvider>
  );
}

export function Tip({ label, side = "top", align = "center", className, children }: { label: ReactNode; side?: TipSide; align?: TipAlign; className?: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} align={align} className={className}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
