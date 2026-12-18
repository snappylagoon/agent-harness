import { cn } from "cn";
import { ChevronDownIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NONE_HIDDEN, hiddenChips, sameHidden, sidewaysDelta } from "./ChipFit";
import type { HiddenChips } from "./ChipFit";

// The filter chips of the model picker in ONE row: it never wraps, scrolls sideways with no scrollbar (feathered edges, the wheel moves it), and a count button at its right end
// (outside the scrolling part) lists every chip once some are cut off. The same component serves the composer's popover and the inline `field` list.
//
//   hidden count = the chips not fully inside the row, measured (scroll, resize, chips change); the button shows only while it is above 0.
//   a chip is revealed (scrolled into view, clear of the feather) when it is focused, when it becomes the selected one, and when it is picked from the list.

export type ChipSpec = {
  readonly id: string;
  readonly label: string;
  /** The mark in the overflow list, and in the chip when `marks` is set or `iconOnly`. */
  readonly mark: ReactNode;
  /** A chip that shows its mark alone (the star): its label is the accessible name and the tooltip. */
  readonly iconOnly?: boolean;
  /** The chip never carries its mark (it has one only in the list). */
  readonly plain?: boolean;
  /** Shown after the label, in the chip and in the overflow list (for example the soft "D" of a default). */
  readonly trailing?: ReactNode;
  /** A chip that cannot be picked: it stays in the row, dimmed, and a click does nothing (it is not `disabled`, so its tooltip still shows). */
  readonly disabled?: boolean;
  /** The tooltip of the chip (a disabled chip says why here). */
  readonly hint?: string;
};

/** The classes of one filter chip: the model picker's provider chips and the harness chips share them. */
export const FILTER_CHIP = "rounded-md border border-input px-2.5 transition-colors aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground";

export type ChipRowProps = {
  readonly chips: readonly ChipSpec[];
  readonly value: string;
  readonly onSelect: (id: string) => void;
  /** Chips carry their mark (the composer) or only their name (the form field: the group headings below carry the marks). */
  readonly marks: boolean;
  readonly className?: string;
  /** The classes of one chip. */
  readonly chipClassName: string;
  readonly label?: string;
  /** The name of the overflow list and of its count button ("More providers" for the model picker). */
  readonly overflowLabel?: string;
};

const chipNodes = (scroller: HTMLElement): HTMLElement[] => [...scroller.querySelectorAll<HTMLElement>("[data-chip]")];

function reveal(scroller: HTMLElement | null, id: string, behavior: ScrollBehavior): void {
  const chip = scroller === null ? undefined : chipNodes(scroller).find((node) => node.getAttribute("data-chip") === id);
  chip?.scrollIntoView?.({ inline: "nearest", block: "nearest", behavior });
}

export function ChipRow({ chips, value, onSelect, marks, className, chipClassName, label = "Filter models", overflowLabel = "More providers" }: ChipRowProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<HiddenChips>(NONE_HIDDEN);
  const frame = useRef<number | null>(null);

  const measure = useCallback((): void => {
    const box = scroller.current;
    if (box === null) {
      return;
    }
    const row = box.getBoundingClientRect();
    const next = hiddenChips(chipNodes(box).map((node) => {
      const { left, right } = node.getBoundingClientRect();
      return { id: node.getAttribute("data-chip") ?? "", left, right };
    }), row);
    setHidden((previous) => (sameHidden(previous, next) ? previous : next));
  }, []);
  const schedule = useCallback((): void => {
    if (typeof requestAnimationFrame === "undefined") {
      measure();
    } else if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        measure();
      });
    }
  }, [measure]);

  useLayoutEffect(measure, [measure, chips, marks]);
  useEffect(() => {
    const box = scroller.current;
    if (box === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const sizes = new ResizeObserver(schedule);
    sizes.observe(box);
    for (const child of box.children) {
      sizes.observe(child);
    }
    return () => {
      sizes.disconnect();
      if (frame.current !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(frame.current);
      }
      frame.current = null;
    };
  }, [schedule]);

  // the wheel moves the row sideways while it overflows (a native listener: React's wheel is passive and could not stop the page from scrolling)
  useEffect(() => {
    const box = scroller.current;
    if (box === null) {
      return;
    }
    const onWheel = (event: WheelEvent): void => {
      const delta = sidewaysDelta(event, box);
      if (delta !== null) {
        event.preventDefault();
        box.scrollLeft += delta;
      }
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, []);

  // the selected chip is in view when the row opens and when it changes
  const opened = useRef(false);
  useLayoutEffect(() => {
    reveal(scroller.current, value, opened.current ? "smooth" : "auto");
    opened.current = true;
  }, [value]);

  const select = (id: string): void => {
    onSelect(id);
    // after the list has closed and the row has been drawn; a chip that is already the selected one does not change `value`
    requestAnimationFrame(() => reveal(scroller.current, id, "smooth"));
  };

  return (
    <div className={cn("flex shrink-0 items-center gap-1 px-2 pb-1.5", className)}>
      <FadeScroll
        ref={scroller}
        axis="x"
        onScroll={schedule}
        className="-my-1 min-w-0 flex-1 scroll-px-6 overflow-x-auto overflow-y-hidden overscroll-x-contain py-1 scrollbar-none"
      >
        <ToggleGroup
          aria-label={label}
          size="sm"
          spacing={1}
          value={[value]}
          onValueChange={(next) => {
            // a pressed chip stays pressed: the set has exactly one; a disabled chip is never picked
            if (next[0] !== undefined && chips.find((chip) => chip.id === String(next[0]))?.disabled !== true) {
              select(String(next[0]));
            }
          }}
          onFocus={(event) => {
            const target = event.target as HTMLElement;
            if (target.hasAttribute("data-chip")) {
              target.scrollIntoView?.({ inline: "nearest", block: "nearest" });
            }
          }}
          className="w-max flex-nowrap"
        >
          {chips.map((chip) => {
            const shown = chip.iconOnly === true || (marks && chip.plain !== true);
            const item = (
              <ToggleGroupItem
                key={chip.id}
                value={chip.id}
                data-chip={chip.id}
                className={cn("group/chip", chipClassName, chip.disabled === true && "cursor-not-allowed opacity-50")}
                {...(chip.disabled === true ? { "aria-disabled": true, "data-disabled": "" } : {})}
                {...(chip.iconOnly === true ? { "aria-label": chip.label } : {})}
              >
                {shown ? chip.mark : null}
                {chip.iconOnly === true ? null : chip.label}
                {chip.trailing}
              </ToggleGroupItem>
            );
            const tip = chip.iconOnly === true ? chip.label : chip.hint;
            return tip !== undefined ? (
              <Tooltip key={chip.id}>
                <TooltipTrigger render={item} />
                <TooltipContent>{tip}</TooltipContent>
              </Tooltip>
            ) : (
              item
            );
          })}
        </ToggleGroup>
      </FadeScroll>
      {hidden.count === 0 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button type="button" variant="ghost" size="sm" data-chip-overflow aria-label={`${overflowLabel}: ${hidden.count} hidden`} className="shrink-0 gap-0.5 px-1.5 text-muted-foreground" />}
          >
            <ChevronDownIcon aria-hidden />
            <span className="tabular-nums">{hidden.count}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" aria-label={overflowLabel} className="w-60 p-0">
            <FadeScroll axis="y" className="max-h-72 overflow-y-auto p-1">
              <DropdownMenuRadioGroup value={value} onValueChange={(next) => select(String(next))}>
                {chips.map((chip) => (
                  <DropdownMenuRadioItem key={chip.id} value={chip.id} closeOnClick disabled={chip.disabled === true} data-chip-option={chip.id}>
                    {chip.mark}
                    <span className="truncate">{chip.label}</span>
                    {chip.trailing}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </FadeScroll>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
