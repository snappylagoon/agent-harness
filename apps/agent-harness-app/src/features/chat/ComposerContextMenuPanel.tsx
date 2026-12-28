import type { ComponentProps } from "react";

import { Popover, PopoverContent } from "@/components/ui/popover";
import { useDockPanelVisible } from "../layout/PaneGeometry";

type PanelProps = Pick<ComponentProps<typeof PopoverContent>, "anchor" | "children" | "id" | "initialFocus" | "onMouseDown"> & {
  readonly label: string;
  readonly bounded?: boolean;
};

/** Portaled out of its pane, so hiding the tab does not hide it: it closes itself. */
export function ComposerContextMenuPanel({ label, initialFocus = false, bounded, ...props }: PanelProps) {
  const visible = useDockPanelVisible();
  return (
    <Popover open={visible}>
      <PopoverContent
        {...props}
        side="top"
        align="start"
        sideOffset={8}
        initialFocus={initialFocus}
        finalFocus={false}
        aria-label={label}
        data-slot="composer-context-menu-panel"
        className={`w-(--anchor-width) max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0 ${bounded ? "max-h-[min(var(--available-height),18rem)] overscroll-contain" : "max-h-(--available-height)"}`}
      />
    </Popover>
  );
}
