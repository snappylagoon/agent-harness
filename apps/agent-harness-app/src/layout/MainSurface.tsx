import type { ComponentProps } from "react";
import { cn } from "cn";

/** An actual measured body, below its owner's header. The desktop outline
 * consumes space inside this container; it never overlays controls. */
export function MainSurface({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("main-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)} {...props} />;
}
