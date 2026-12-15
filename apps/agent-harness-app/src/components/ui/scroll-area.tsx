import * as React from "react"
import { NO_EDGES, fadeMask, sameEdges, scrollEdges } from "../../lib/ScrollEdges"
import type { ScrollEdges } from "../../lib/ScrollEdges"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

/** The edges of a scroll box that have more content beyond them, kept current as it scrolls, resizes or its content changes. */
function useScrollEdges(enabled: boolean) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [edges, setEdges] = React.useState<ScrollEdges>(NO_EDGES)
  const update = React.useCallback(() => {
    const node = ref.current
    if (node !== null) {
      const next = scrollEdges(node)
      setEdges((previous) => (sameEdges(previous, next) ? previous : next))
    }
  }, [])
  React.useEffect(() => {
    const node = ref.current
    if (!enabled || node === null) {
      return
    }
    update()
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update)
    sizes?.observe(node)
    const changes = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      update()
      for (const child of node.children) {
        sizes?.observe(child)
      }
    })
    changes?.observe(node, { childList: true, subtree: true })
    for (const child of node.children) {
      sizes?.observe(child)
    }
    return () => {
      sizes?.disconnect()
      changes?.disconnect()
    }
  }, [enabled, update])
  return { ref, edges, update }
}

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
