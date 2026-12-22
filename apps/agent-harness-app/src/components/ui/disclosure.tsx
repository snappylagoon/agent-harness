import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "cn";

type DisclosureProps = {
  readonly title: ReactNode;
  readonly icon?: LucideIcon;
  /** A short fact at the end of the header, for example a count or "Custom". */
  readonly hint?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly bordered?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
  readonly [dataAttribute: `data-${string}`]: string | undefined;
};

/** A header with a chevron that turns when open, in place of the bare triangle of a native `details`. */
export function Disclosure({ title, icon: Icon, hint, defaultOpen = false, bordered = false, className, children, ...data }: DisclosureProps) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn("group/disclosure", bordered && "rounded-xl border bg-card", className)} {...data}>
      <CollapsibleTrigger className={cn("flex w-full items-center gap-2 rounded-lg text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", bordered && "px-3 py-2.5")}>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[open]/disclosure:rotate-90" />
        {Icon === undefined ? null : <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 truncate">{title}</span>
        {hint === undefined ? null : <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{hint}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent className={cn(bordered ? "px-3 pb-3 pt-1" : "pt-2")}>{children}</CollapsibleContent>
    </Collapsible>
  );
}
