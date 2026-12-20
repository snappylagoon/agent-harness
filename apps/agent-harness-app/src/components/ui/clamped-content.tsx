import { useCallback, useId, useLayoutEffect, useRef, useState } from "react"
import type { ReactNode } from "react"
import { cn } from "cn"

import { CLAMP_LINES, ClampEvent, ClampState, EXPANDED_MAX_HEIGHT, cappedText, overflowsBox, overflowsLines, sendClamp, useClampState } from "../../lib/Clamp"
import { useFadeScroll } from "../../lib/useFadeScroll"

export type ClampMeasure = (element: HTMLElement) => { readonly contentHeight: number; readonly lineHeight: number; readonly boxHeight: number }

export const measureLayout: ClampMeasure = (element) => {
  const style = getComputedStyle(element)
  const line = parseFloat(style.lineHeight)
  return { contentHeight: element.scrollHeight, boxHeight: element.clientHeight, lineHeight: Number.isNaN(line) ? (parseFloat(style.fontSize) || 16) * 1.5 : line }
}

type ClampedContentProps = {
  messageKey: string
  maxLines?: number
  text?: string
  children?: ReactNode
  bodyClassName?: string
  className?: string
  as?: "div" | "pre"
  toggleSide?: "start" | "end"
  expandedScroll?: boolean
  bleed?: string
  measure?: ClampMeasure
}

function ClampedContent({ messageKey, maxLines = CLAMP_LINES, text, children, bodyClassName, className, as = "div", toggleSide = "end", expandedScroll = false, bleed, measure = measureLayout }: ClampedContentProps) {
  const state = useClampState(messageKey)
  const [measured, setMeasured] = useState({ overflowing: false, boxOverflowing: false })
  const body = useRef<HTMLElement | null>(null)
  const bodyId = useId()
  const expanded = state === ClampState.Expanded
  const capped = text === undefined ? null : cappedText(text)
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
  }, [read, text, expanded])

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
      { }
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
          className={cn("min-w-0", scrolling ? "overflow-x-hidden overflow-y-auto [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border" : "overflow-hidden", bodyClassName)}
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
