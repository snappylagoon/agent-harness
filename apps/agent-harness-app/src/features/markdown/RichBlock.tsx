import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { HeaderPosition, headerPosition } from "./HeaderPosition";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopied } from "../../lib/UseCopied";

/** Header stays outside the horizontal scroll container so it sticks to the transcript viewport. */
export function RichBlock({ type, copyText, transparent = false, code = false, actions, children }: { type: string; copyText: () => string; transparent?: boolean; code?: boolean; actions?: ReactNode; children: ReactNode }) {
  const { copied, copy } = useCopied();
  const root = useRef<HTMLElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<HeaderPosition>(HeaderPosition.Flow);
  useEffect(() => {
    const block = root.current, heading = header.current;
    if (block === null || heading === null) return;
    let viewport: HTMLElement | null = block.parentElement;
    while (viewport !== null && !/(auto|scroll)/.test(getComputedStyle(viewport).overflowY)) viewport = viewport.parentElement;
    const scrollOwner = viewport ?? window;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      // Sticky's containing scrollport includes its padding. Cancel that inset so
      // the header covers the viewport edge rather than leaving code visible above it.
      heading.style.top = `${-(viewport === null ? 0 : parseFloat(getComputedStyle(viewport).paddingTop) || 0)}px`;
      const bounds = block.getBoundingClientRect();
      setPosition(headerPosition(bounds.top, bounds.bottom, heading.getBoundingClientRect().height, viewport?.getBoundingClientRect().top ?? 0));
    };
    const schedule = () => { if (frame === null) frame = requestAnimationFrame(measure); };
    scrollOwner.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(block);
    if (block.parentElement !== null) observer?.observe(block.parentElement);
    observer?.observe(heading);
    if (viewport !== null) observer?.observe(viewport);
    measure();
    return () => { scrollOwner.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule); observer?.disconnect(); if (frame !== null) cancelAnimationFrame(frame); };
  }, []);
  return <section ref={root} data-code-block={code} data-header-position={position} data-transparent-header={transparent} data-slot="markdown-rich-block" data-type={type} className="relative mb-2! min-w-0">
    <div ref={header} data-slot="markdown-block-header" className="sticky top-0 z-10 flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="truncate font-mono">{type}</span>
      <div className="flex shrink-0 items-center gap-1">{actions}
      <Button type="button" variant="ghost" size="icon-xs" aria-label={copied ? `Copied ${type}` : `Copy ${type}`} title={copied ? "Copied" : "Copy"} onClick={() => void copy(copyText())}>{copied ? <CheckIcon /> : <CopyIcon />}</Button>
      </div>
    </div>
    {children}
  </section>;
}
