import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { useHorizontalWheel } from "../../lib/HorizontalScroll";
import { Tip } from "../sidebar/Tip";

export type RightSidebarTab = { readonly id: string; readonly label: string; readonly icon?: ReactNode };

const MORE = "More right sidebar tabs";

export function RightSidebarTabs({ tabs, activeId, onSelect }: {
  tabs: readonly RightSidebarTab[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useHorizontalWheel(viewport);

  useLayoutEffect(() => {
    const box = frame.current;
    const items = track.current;
    if (box === null || items === null) return;
    const measure = () => setOverflow(items.offsetWidth > box.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(items);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const box = viewport.current;
    const selected = track.current?.querySelector('[aria-selected="true"]');
    if (box === null || selected === null || selected === undefined) return;
    const bounds = box.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.left < bounds.left) box.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) box.scrollLeft += item.right - bounds.right;
  }, [activeId, overflow]);

  return (
    <div ref={frame} className="flex h-full min-w-0 flex-1 items-center gap-1">
      <FadeScroll ref={viewport} axis="x" gutter="auto" data-slot="right-sidebar-tabs"
        role="tablist" aria-label="Right sidebar tabs"
        className="h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        <div ref={track} role="presentation" className="flex h-full w-max items-center gap-0.5 px-1">
          {tabs.map(({ id, label, icon }) => (
            <Tip key={id} label={label} side="bottom">
              <button type="button" role="tab" aria-label={label} aria-selected={id === activeId}
                className={cn("app-tab", icon !== undefined && "w-(--chrome-control-height) justify-center px-0!")}
                onClick={() => onSelect(id)}>
                {icon ?? label}
              </button>
            </Tip>
          ))}
        </div>
      </FadeScroll>
      {overflow ? (
        <DropdownMenu>
          <Tip label={MORE} side="bottom">
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm"
              className="size-(--chrome-control-height) shrink-0" aria-label={MORE} />}>
              <ChevronDownIcon aria-hidden="true" />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuRadioGroup value={activeId} onValueChange={onSelect}>
              {tabs.map(({ id, label, icon }) => (
                <DropdownMenuRadioItem key={id} value={id}>
                  {icon}<span className="truncate">{label}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
