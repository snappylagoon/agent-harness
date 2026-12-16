import * as React from "react"
import { fadeMask } from "../../lib/ScrollEdges"
import { useScrollEdges } from "../../lib/useScrollEdges"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"
import { cn } from "cn"

/** The height of the table header cells that are stuck (`position: sticky` moves the cells, not the `thead`) at the top of `viewport` right now (0 when none is): the top fade must start below it. */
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
  /** Softens the top and bottom edge, each only while there is more content in that direction. */
  fade?: boolean
  /** Classes of the scrolling viewport (the element that carries the fade mask); `className` is the frame around it. */
  viewportClassName?: string
  /** Gets the viewport element, for a caller that reads or drives the scroll position. */
  viewportRef?: React.RefObject<HTMLDivElement | null>
  /** Called on every scroll of the viewport. */
  onViewportScroll?: React.UIEventHandler<HTMLDivElement>
  /** Extra props of the viewport (for example another `data-slot`). */
  viewportProps?: Record<`data-${string}`, string | number | undefined>
}

/**
 * A scroll box. With `fade`, the mask sits on the viewport only: the scrollbar and the frame are siblings of the masked element, so the scrollbar is never faded, and a table
 * header stuck at the top of the viewport is excluded from the top fade (the fade starts below it). The scrollbar is shown whenever the content overflows.
 */
function ScrollArea({
  className,
  children,
  fade = false,
  viewportClassName,
  viewportRef,
  onViewportScroll,
  viewportProps,
  ...props
}: ScrollAreaProps) {
  const { ref, edges, update } = useScrollEdges(fade)
  const [inset, setInset] = React.useState(0)
  const refresh = React.useCallback((): void => {
    update()
    if (ref.current !== null) {
      setInset(stuckHeaderHeight(ref.current))
    }
  }, [ref, update])
  const mask = fade ? fadeMask(edges, undefined, edges.top ? inset : 0) : undefined
  const setRef = React.useCallback((node: HTMLDivElement | null): void => {
    ref.current = node
    if (viewportRef !== undefined) {
      viewportRef.current = node
    }
  }, [ref, viewportRef])
  // the stuck header changes with the scroll position and with the content: measure again after each render (a state set to the same value renders nothing)
  React.useEffect(() => {
    if (fade) {
      refresh()
    }
  })
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        {...viewportProps}
        ref={setRef}
        data-scrolled={fade && edges.top ? "" : undefined}
        data-fade-top={fade && edges.top ? "" : undefined}
        data-fade-bottom={fade && edges.bottom ? "" : undefined}
        onScroll={(event) => {
          onViewportScroll?.(event)
          if (fade) {
            refresh()
          }
        }}
        style={mask === undefined ? undefined : { maskImage: mask, WebkitMaskImage: mask }}
        className={cn("size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1", viewportClassName)}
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
