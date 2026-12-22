import { cn } from "cn";
import { useLayoutEffect, useRef } from "react";

import { FadeScroll } from "@/components/ui/fade-scroll";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChipSpec } from "./ChipRow";

export type ProviderRailProps = {
  readonly chips: readonly ChipSpec[];
  readonly value: string;
  readonly onSelect: (id: string) => void;
  readonly label?: string;
  readonly className?: string;
};

const railItem = (scroller: HTMLElement | null, id: string): HTMLElement | undefined =>
  scroller === null ? undefined : [...scroller.querySelectorAll<HTMLElement>("[data-chip]")].find((node) => node.getAttribute("data-chip") === id);

export function ProviderRail({ chips, value, onSelect, label = "Filter models", className }: ProviderRailProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  useLayoutEffect(() => {
    railItem(scroller.current, value)?.scrollIntoView?.({ block: "nearest", behavior: opened.current ? "smooth" : "auto" });
    opened.current = true;
  }, [value]);

  const select = (id: string): void => {
    onSelect(id);
    requestAnimationFrame(() => railItem(scroller.current, id)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
  };

  return (
    <FadeScroll
      ref={scroller}
      axis="y"
      data-slot="provider-rail"
      className={cn("shrink-0 overflow-y-auto overflow-x-hidden border-r p-1.5 scrollbar-none", className)}
    >
      <ToggleGroup
        aria-label={label}
        orientation="vertical"
        className="flex-col items-stretch"
        size="sm"
        spacing={1}
        value={[value]}
        onValueChange={(next) => {
          if (next[0] !== undefined && chips.find((chip) => chip.id === String(next[0]))?.disabled !== true) {
            select(String(next[0]));
          }
        }}
        onFocus={(event) => {
          const target = event.target as HTMLElement;
          if (target.hasAttribute("data-chip")) {
            target.scrollIntoView?.({ block: "nearest" });
          }
        }}
        onKeyDownCapture={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-chip]:not([aria-disabled=true]):not([disabled])")];
          const at = items.indexOf(event.target as HTMLElement);
          if (at < 0 || items.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          const next = (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        {chips.map((chip) => {
          const tip = chip.hint ?? chip.label;
          return (
            <Tooltip key={chip.id}>
              <TooltipTrigger
                render={
                  <ToggleGroupItem
                    value={chip.id}
                    data-chip={chip.id}
                    aria-label={chip.label}
                    className={cn(
                      "group/chip size-8 min-w-8 rounded-md border border-transparent p-0 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-pressed:border-input aria-pressed:bg-muted aria-pressed:text-foreground",
                      chip.disabled === true && "cursor-not-allowed opacity-50",
                    )}
                    {...(chip.disabled === true ? { "aria-disabled": true, "data-disabled": "" } : {})}
                  >
                    {chip.mark}
                  </ToggleGroupItem>
                }
              />
              <TooltipContent side="left">{tip}</TooltipContent>
            </Tooltip>
          );
        })}
      </ToggleGroup>
    </FadeScroll>
  );
}
