import type { ComponentProps } from "react";
import { cn } from "cn";

export function MainSurface({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("main-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)} {...props} />;
}
