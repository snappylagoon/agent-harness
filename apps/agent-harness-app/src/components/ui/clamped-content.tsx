import { useCallback, useId, useLayoutEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { cn } from "cn"

import { CLAMP_LINES, ClampEvent, ClampState, EXPANDED_MAX_HEIGHT, cappedText, overflowsBox, overflowsLines, sendClamp, useClampState } from "../../lib/Clamp"
import { useFadeScroll } from "../../lib/useFadeScroll"

/** The layout read: the content height, the line height and the height the box shows (its client height), in px. */
export type ClampMeasure = (element: HTMLElement) => { readonly contentHeight: number; readonly lineHeight: number; readonly boxHeight: number }

/** The real layout. A line height of `normal` counts as 1.5 times the font size, so a box never reads as empty. */
export const measureLayout: ClampMeasure = (element) => {
  const style = getComputedStyle(element)
  const line = parseFloat(style.lineHeight)
  return { contentHeight: element.scrollHeight, boxHeight: element.clientHeight, lineHeight: Number.isNaN(line) ? (parseFloat(style.fontSize) || 16) * 1.5 : line }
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
  /**
   * Tool text and agent / sub-agent blocks: while Expanded, the box is at most `EXPANDED_MAX_HEIGHT` tall and scrolls inside it (thin scrollbar, feathered edges, clipped by the rounded frame).
   * Off for the person's bubble: expanded, it is as tall as its text.
   */
  expandedScroll?: boolean
  /** With `expandedScroll`: a CSS length by which the scroll box reaches past the container's padding on the right, so its scrollbar sits at the container's edge, under its rounded corners (the content keeps its place). */
  bleed?: string
  /** For a test: a layout read that does not need a browser. */
  measure?: ClampMeasure
}

// A long message is cut after `maxLines` lines with a feather at its end and a "Show full message" button, never a scrollbar (docs/APP.md, "Long messages").
// The cut is CSS (`max-height` in `lh` units), so the very first paint is already cut. The feather is a mask: it fades whatever is behind the text, so it has no colour
// of its own and matches the bubble, the card and the tool row in both themes. The text stays in the page, so it can be selected and copied while it is cut.
function ClampedContent({ messageKey, maxLines = CLAMP_LINES, text, children, bodyClassName, className, as = "div", toggleSide = "end", expandedScroll = false, bleed, measure = measureLayout }: ClampedContentProps) {
  const state = useClampState(messageKey)
  const [measured, setMeasured] = useState({ overflowing: false, boxOverflowing: false })
  const body = useRef<HTMLElement | null>(null)
  const bodyId = useId()
  const expanded = state === ClampState.Expanded
  const capped = text === undefined ? null : cappedText(text)
  // Expanded + `expandedScroll` is the one scrolling mode; the collapsed mask and the feather of the scroll box are never on together.
  const scrolling = expanded && expandedScroll
  const fade = useFadeScroll<HTMLElement>({ enabled: scrolling, gutter: "auto", ref: body })

  const read = useCallback(() => {
    if (body.current === null) return
    const layout = measure(body.current)
    const next = { overflowing: overflowsLines({ ...layout, maxLines }), boxOverflowing: overflowsBox(layout) }
    setMeasured((previous) => (previous.overflowing === next.overflowing && previous.boxOverflowing === next.boxOverflowing ? previous : next))
  }, [measure, maxLines])

  useLayoutEffect(() => {
    read()
    const element = body.current
    if (element === null || typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [read, text, expanded]) // not `children`: a fresh element every render would re-create the observer; the observer re-reads when the size changes

  const { overflowing, boxOverflowing } = measured
  const cut = !expanded
  const Body = as
  const bodyStyle = scrolling
    ? { ...fade.style, maxHeight: EXPANDED_MAX_HEIGHT, overscrollBehavior: "auto", ...(bleed === undefined ? {} : { paddingRight: bleed }) }
    : cut
      ? { maxHeight: `${maxLines}lh`, ...(overflowing ? { maskImage: "linear-gradient(to bottom, #000 calc(100% - 2lh), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 2lh), transparent)" } : {}) }
      : undefined
  return (
    <div data-slot="clamped-content" data-state={state} data-overflowing={overflowing || undefined} className={cn("flex min-w-0 flex-col", className)}>
      {/* The frame clips the scroll box and its scrollbar to the container's rounded corners (`rounded-md` plus `overflow-hidden`, inside the container that is itself rounded and clipped); without a scroll box it changes nothing. */}
      <div data-slot="clamped-frame" style={scrolling && bleed !== undefined ? { marginRight: `calc(-1 * ${bleed})` } : undefined} className="min-w-0 overflow-hidden rounded-md">
        <Body
          id={bodyId}
          ref={fade.ref as never}
          data-slot="clamped-body"
          data-scrolling={scrolling || undefined}
          data-scrolls={(scrolling && boxOverflowing) || undefined}
          data-fade-top={fade.attributes["data-fade-top"]}
          data-fade-bottom={fade.attributes["data-fade-bottom"]}
          onScroll={scrolling ? (fade.onScroll as never) : undefined}
          style={bodyStyle}
          className={cn("min-w-0", scrolling ? "overflow-x-hidden overflow-y-auto [scrollbar-width:thin] [scrollbar-color:color-mix(in_oklab,var(--foreground)_35%,transparent)_transparent] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border" : "overflow-hidden", bodyClassName)}
        >
          {capped === null ? children : capped.shown}
        </Body>
      </div>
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
