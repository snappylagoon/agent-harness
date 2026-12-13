import type { ComponentProps } from "react";
import { cn } from "cn";

import { Switch } from "@/components/ui/switch";

/** A chrome control's hit area around the existing compact switch track and thumb. */
export function ChromeSwitch({ className, style, ...props }: ComponentProps<typeof Switch>) {
  return (
    <Switch
      {...props}
      style={{ ...style, height: "var(--chrome-control-height)", width: "var(--chrome-control-height)", background: "transparent" }}
      className={cn("before:absolute before:left-1/2 before:-translate-x-1/2 before:rounded-full data-[size=sm]:before:h-3.5 data-[size=sm]:before:w-6 data-[size=default]:before:h-[18.4px] data-[size=default]:before:w-8 after:hidden data-checked:before:bg-primary data-unchecked:before:bg-input dark:data-unchecked:before:bg-input/80 [&_[data-slot=switch-thumb]]:absolute data-[size=sm]:[&_[data-slot=switch-thumb]]:left-[3px] data-[size=default]:[&_[data-slot=switch-thumb]]:left-0", className)}
    />
  );
}
