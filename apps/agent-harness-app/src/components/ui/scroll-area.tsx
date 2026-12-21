import * as React from "react"
import { useFadeScroll } from "../../lib/useFadeScroll"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

function stuckHeaderHeight(viewport: HTMLElement): number {
  const top = viewport.getBoundingClientRect().top
  for (const header of viewport.querySelectorAll<HTMLElement>("[data-slot=table-header] th")) {
    const rect = header.getBoundingClientRect()
    if (rect.height > 0 && rect.top <= top + 1 && rect.bottom > top) {
      return rect.height
    }
  }
  return 0
}

type ScrollAreaProps = ScrollAreaPrimitive.Root.Props & {
  fade?: boolean
  horizontal?: boolean
  viewportClassName?: string
  viewportRef?: React.RefObject<HTMLDivElement | null>
  onViewportScroll?: React.UIEventHandler<HTMLDivElement>
  viewportProps?: Record<`data-${string}`, string | number | undefined>
}

function ScrollArea({
  className,
  children,
  fade = false,
  horizontal = false,
  viewportClassName,
  viewportRef,
  onViewportScroll,
  viewportProps,
  ...props
}: ScrollAreaProps) {
  const scroll = useFadeScroll<HTMLDivElement>({ enabled: fade, inset: stuckHeaderHeight, gutter: "auto", ref: viewportRef, onScroll: onViewportScroll })
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        {...viewportProps}
        ref={scroll.ref}
        data-scrolled={scroll.edges.top ? "" : undefined}
        {...scroll.attributes}
        onScroll={scroll.onScroll}
        style={scroll.style}
        className={cn("size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1", viewportClassName)}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      {horizontal ? <ScrollBar orientation="horizontal" /> : null}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "flex touch-none transition-colors select-none data-horizontal:h-(--scrollbar-size) data-horizontal:flex-col data-vertical:h-full data-vertical:w-(--scrollbar-size)",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-border"
      />
    </ScrollAreaPrimitive.Scrollbar>
  )
}

export { ScrollArea, ScrollBar }
