import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "cn";

import { Tip, TooltipGroup } from "../features/sidebar/Tip";

export function MainSidebarToggle({ className }: { className?: string }) {
  return (
    <TooltipGroup>
      <Tip label="Toggle sidebar (Ctrl+B)" side="bottom">
        <SidebarTrigger data-main-sidebar-toggle aria-label="Toggle sidebar" className={cn("inline-flex", className)} />
      </Tip>
    </TooltipGroup>
  );
}
