import { cn } from "cn";

import { Tip } from "../../features/sidebar/Tip";

export const DEFAULT_LABEL = "Default";

export type DefaultMarkVariant = "badge" | "text";

export function DefaultMark({ variant = "badge", className }: { variant?: DefaultMarkVariant; className?: string }) {
  if (variant === "text") {
    return (
      <span data-slot="default-mark" data-variant="text" className={cn("shrink-0 text-xs font-normal text-muted-foreground", className)}>
        {" "}({DEFAULT_LABEL.toLowerCase()})
      </span>
    );
  }
  return (
    <Tip label={DEFAULT_LABEL}>
      <span
        data-slot="default-mark"
        data-variant="badge"
        aria-label={DEFAULT_LABEL}
        className={cn("inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] leading-none font-medium text-muted-foreground", className)}
      >
        D
      </span>
    </Tip>
  );
}
