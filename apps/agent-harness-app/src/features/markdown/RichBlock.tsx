import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { HeaderPosition, headerPosition } from "./HeaderPosition";
import { CheckIcon, CopyIcon, ImageIcon, MaximizeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopied } from "../../lib/UseCopied";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { VisualModal } from "./VisualModal";
import { visualPng } from "./VisualExport";

/** Header stays outside the horizontal scroll container so it sticks to the transcript viewport. */
export function RichBlock({ type, copyText, transparent = false, code = false, actions, children }: { type: string; copyText: () => string; transparent?: boolean; code?: boolean; actions?: ReactNode; children: ReactNode }) {
  const { copied, copy } = useCopied();
  const { copied: imageCopied, copyImage } = useCopied();
  const [expanded, setExpanded] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const floating = !code;
  const visual = floating && type !== "Table";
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
      const style = getComputedStyle(heading);
      const extra = parseFloat(style.getPropertyValue("--rich-block-header-sticky-padding")) || 0;
      const clearance = floating ? extra : 0;
      heading.style.top = `${clearance - (viewport === null ? 0 : parseFloat(getComputedStyle(viewport).paddingTop) || 0)}px`;
      const bounds = block.getBoundingClientRect();
      // Use the expanded height for the end boundary, independent of animated padding.
      // Otherwise shrinking at the bottom could toggle end -> sticky -> end repeatedly.
      const height = heading.getBoundingClientRect().height;
      const pinnedHeight = floating ? height : height - (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) + extra;
      setPosition(headerPosition(bounds.top, bounds.bottom, pinnedHeight, viewport?.getBoundingClientRect().top ?? 0));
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
  }, [floating]);
  return <section ref={root} data-floating-controls={floating} data-code-block={code} data-header-position={position} data-transparent-header={transparent} data-slot="markdown-rich-block" data-type={type} className="relative mb-2! min-w-0">
    <div ref={header} data-slot="markdown-block-header" className="sticky top-0 z-10 flex items-center justify-between gap-2 text-xs text-muted-foreground" data-visual-controls>
      {floating ? null : <span className="truncate font-mono">{type}</span>}
      <TooltipGroup><div data-slot="markdown-block-actions" className="flex shrink-0 items-center gap-1">{actions}
        <Tip label={copied ? "Copied" : "Copy source"}><Button type="button" variant="ghost" size="icon-xs" aria-label={copied ? `Copied ${type}` : `Copy ${type}`} onClick={() => void copy(copyText())}>{copied ? <CheckIcon /> : <CopyIcon />}</Button></Tip>
        {visual ? <>
          <Tip label={imageCopied ? "Copied image" : "Copy as image"}><Button type="button" variant="ghost" size="icon-xs" aria-label={imageCopied ? `Copied ${type} as image` : `Copy ${type} as image`} onClick={() => { if (content.current !== null) void copyImage(() => visualPng(content.current!)); }}>{imageCopied ? <CheckIcon /> : <ImageIcon />}</Button></Tip>
          <Tip label="Expand"><Button type="button" variant="ghost" size="icon-xs" aria-label={`Expand ${type}`} onClick={() => setExpanded(true)}><MaximizeIcon /></Button></Tip>
        </> : null}
      </div></TooltipGroup>
    </div>
    <div ref={content} data-slot="rich-block-content">{children}</div>
    {visual ? <VisualModal type={type} open={expanded} onOpenChange={setExpanded}>{children}</VisualModal> : null}
  </section>;
}
