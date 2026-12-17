import { useCallback, useId, useLayoutEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { cn } from "cn"

import { CLAMP_LINES, ClampEvent, ClampState, cappedText, overflowsLines, sendClamp, useClampState } from "../../lib/Clamp"

/** The layout read: the content height and the line height of a box, in px. */
export type ClampMeasure = (element: HTMLElement) => { readonly contentHeight: number; readonly lineHeight: number }

/** The real layout. A line height of `normal` counts as 1.5 times the font size, so a box never reads as empty. */
export const measureLayout: ClampMeasure = (element) => {
  const style = getComputedStyle(element)
  const line = parseFloat(style.lineHeight)
  return { contentHeight: element.scrollHeight, lineHeight: Number.isNaN(line) ? (parseFloat(style.fontSize) || 16) * 1.5 : line }
}

type ClampedContentProps = {
  /** Where the person's choice is kept while the app is open; the same message must always give the same key. */
  messageKey: string
  maxLines?: number
  /** A string to draw (cut at `MAX_EXPANDED_CHARS`, with a note); use it instead of `children` for tool text. */
  text?: string
  children?: ReactNode
  /** Classes of the box that holds the content: its font and its line height decide what "a line" is. */
  bodyClassName?: string
  className?: string
  /** `pre` keeps the whitespace of a tool's text. */
  as?: "div" | "pre"
  /** Which side the button is on: `end` (right) for the person's message, `start` (left) for an agent message and for tool text. */
  toggleSide?: "start" | "end"
  /** For a test: a layout read that does not need a browser. */
  measure?: ClampMeasure
}

// A long message is cut after `maxLines` lines with a feather at its end and a "Show full message" button, never a scrollbar (docs/APP.md, "Long messages").
// The cut is CSS (`max-height` in `lh` units), so the very first paint is already cut. The feather is a mask: it fades whatever is behind the text, so it has no colour
// of its own and matches the bubble, the card and the tool row in both themes. The text stays in the page, so it can be selected and copied while it is cut.
function ClampedContent({ messageKey, maxLines = CLAMP_LINES, text, children, bodyClassName, className, as = "div", toggleSide = "end", measure = measureLayout }: ClampedContentProps) {
  const state = useClampState(messageKey)
  const [overflowing, setOverflowing] = useState(false)
  const body = useRef<HTMLElement | null>(null)
  const bodyId = useId()
  const expanded = state === ClampState.Expanded
  const capped = text === undefined ? null : cappedText(text)

  const read = useCallback(() => {
    if (body.current !== null) setOverflowing(overflowsLines({ ...measure(body.current), maxLines }))
  }, [measure, maxLines])

  useLayoutEffect(() => {
    read()
    const element = body.current
    if (element === null || typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [read, text, children])

  const cut = !expanded
  const Body = as
  return (
    <div data-slot="clamped-content" data-state={state} data-overflowing={overflowing || undefined} className={cn("flex min-w-0 flex-col", className)}>
      <Body
        id={bodyId}
        ref={body as never}
        data-slot="clamped-body"
        style={cut ? { maxHeight: `${maxLines}lh`, ...(overflowing ? { maskImage: "linear-gradient(to bottom, #000 calc(100% - 2lh), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 2lh), transparent)" } : {}) } : undefined}
        className={cn("min-w-0 overflow-hidden", bodyClassName)}
      >
        {capped === null ? children : capped.shown}
      </Body>
      {expanded && capped !== null && capped.omitted > 0 ? (
        <p data-slot="clamped-note" className="mt-1 text-xs text-muted-foreground">{`Showing the first ${capped.shown.length.toLocaleString("en-US")} of ${text?.length.toLocaleString("en-US")} characters.`}</p>
      ) : null}
      {overflowing ? (
        <button
          type="button"
          data-slot="clamped-toggle"
          data-side={toggleSide}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => sendClamp(messageKey, expanded ? ClampEvent.Collapse : ClampEvent.Expand)}
          className={cn("mt-1 cursor-pointer rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", toggleSide === "start" ? "w-full text-left" : "w-full text-right")}
        >
          {expanded ? "Show less" : "Show full message"}
        </button>
      ) : null}
    </div>
  )
}

export { ClampedContent }
