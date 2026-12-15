import * as React from "react"
import { fadeMask } from "../../lib/ScrollEdges"
import { useScrollEdges } from "../../lib/useScrollEdges"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

/** `fade` softens the top and bottom edge, each only while there is more content in that direction. */
function ScrollArea({
  className,
  children,
  fade = false,
  ...props
}: ScrollAreaPrimitive.Root.Props & { fade?: boolean }) {
  const { ref, edges, update } = useScrollEdges(fade)
  const mask = fade ? fadeMask(edges) : undefined
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={ref}
        data-slot="scroll-area-viewport"
        data-fade-top={fade && edges.top ? "" : undefined}
        data-fade-bottom={fade && edges.bottom ? "" : undefined}
        onScroll={fade ? update : undefined}
        style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
        className="size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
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
        "flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent data-vertical:h-full data-vertical:w-2.5 data-vertical:border-l data-vertical:border-l-transparent",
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
