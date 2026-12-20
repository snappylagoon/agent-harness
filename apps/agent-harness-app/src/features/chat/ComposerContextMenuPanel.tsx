import type { ComponentProps } from "react";

import { Popover, PopoverContent } from "@/components/ui/popover";

type PanelProps = Pick<ComponentProps<typeof PopoverContent>, "anchor" | "children" | "id" | "initialFocus" | "onMouseDown"> & {
  readonly label: string;
};

export function ComposerContextMenuPanel({ label, initialFocus = false, ...props }: PanelProps) {
  return (
    <Popover open>
      <PopoverContent
        {...props}
        side="top"
        align="start"
        sideOffset={8}
        initialFocus={initialFocus}
        finalFocus={false}
        aria-label={label}
        data-slot="composer-context-menu-panel"
        className="max-h-(--available-height) w-(--anchor-width) max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0"
      />
    </Popover>
  );
}
