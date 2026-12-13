import * as React from "react"

import {
  SPLIT_DEFAULT,
  clampFraction,
  fractionAfterKey,
  fractionBounds,
} from "@/components/ui/lib/split-size"
import { cn } from "cn"

type SplitHandleProps = {
  /** The share of the column the top pane has now, 0..1. */
  fraction: number
  /** Called on every move of a drag or a key. */
  onFractionChange: (fraction: number) => void
  /** Called when a move ends (pointer up, a key, a double click): save it. */
  onCommit: (fraction: number) => void
  /** The column the two panes share: its height and its top edge give the fraction. */
  containerRef: React.RefObject<HTMLElement | null>
  minTop: number
  minBottom: number
  label: string
  className?: string
}

/**
 * The horizontal splitter between two stacked panes (`role="separator"`, the share of the top pane in `aria-valuenow`): drag it (pointer
 * capture), Up and Down step by 5 %, Home and End go to the bounds, a double click restores the default. The caller does not render it on
 * mobile.
 */
function SplitHandle({
  fraction,
  onFractionChange,
  onCommit,
  containerRef,
  minTop,
  minBottom,
  label,
  className,
}: SplitHandleProps) {
  const dragging = React.useRef(false)
  const last = React.useRef(fraction)
  const total = () => containerRef.current?.getBoundingClientRect().height ?? 0
  const bounds = fractionBounds(total(), minTop, minBottom)

  const move = (next: number) => {
    last.current = next
    onFractionChange(next)
  }
  const end = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!dragging.current) {
      return
    }
    dragging.current = false
    document.body.style.removeProperty("user-select")
    document.body.style.removeProperty("cursor")
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // The capture is already gone.
    }
    if (commit) {
      onCommit(last.current)
    }
  }

  return (
    <div
      data-slot="split-handle"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={Math.round(fraction * 100)}
      aria-valuemin={Math.round(bounds.min * 100)}
      aria-valuemax={Math.round(bounds.max * 100)}
      tabIndex={0}
      title="Drag to resize, double click to reset"
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return
        }
        dragging.current = true
        last.current = fraction
        document.body.style.setProperty("user-select", "none")
        document.body.style.setProperty("cursor", "row-resize")
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // No capture (a test DOM): the drag still follows the events it gets.
        }
      }}
      onPointerMove={(event) => {
        const box = containerRef.current?.getBoundingClientRect()
        if (!dragging.current || !box || box.height <= 0) {
          return
        }
        move(clampFraction((event.clientY - box.top) / box.height, box.height, minTop, minBottom))
      }}
      onPointerUp={(event) => end(event, true)}
      onPointerCancel={(event) => end(event, false)}
      onDoubleClick={() => {
        const next = clampFraction(SPLIT_DEFAULT, total(), minTop, minBottom)
        move(next)
        onCommit(next)
      }}
      onKeyDown={(event) => {
        const next = fractionAfterKey(fraction, event.key, total(), minTop, minBottom)
        if (next !== null) {
          event.preventDefault()
          move(next)
          onCommit(next)
        }
      }}
      className={cn(
        "relative z-10 -my-1 flex h-2 shrink-0 touch-none cursor-row-resize items-center outline-none transition-colors after:absolute after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2 after:bg-sidebar-border hover:after:h-[3px] hover:after:bg-sidebar-ring focus-visible:after:h-[3px] focus-visible:after:bg-sidebar-ring active:after:h-[3px] active:after:bg-sidebar-ring",
        className
      )}
    />
  )
}

export { SplitHandle }
export type { SplitHandleProps }
