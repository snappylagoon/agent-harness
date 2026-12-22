import { cn } from "cn"
import { Loader2Icon } from "lucide-react"
import type { LucideIcon } from "lucide-react"

type SpinnerProps = React.ComponentProps<"svg"> & {
  /** The glyph that turns. */
  readonly icon?: LucideIcon
  /** False keeps the glyph still, in the same frame (a refresh button that only turns while it works). */
  readonly spinning?: boolean
  /** Hidden from assistive technology: the control or row around it already says what is happening. */
  readonly decorative?: boolean
}

/**
 * The one turning icon. The glyph sits in a square frame that clips: a turning glyph reaches past its own box, and the browser counts that as scrollable overflow, so a scroller that fits to the pixel flips its scrollbar on and off every frame. `className` sizes and places the frame (default `size-4`); the glyph fills it and takes the text colour.
 */
function Spinner({ className, icon: Icon = Loader2Icon, spinning = true, decorative = false, ...props }: SpinnerProps) {
  return (
    <span data-slot="spin-frame" className={cn("inline-flex aspect-square size-4 shrink-0 items-center justify-center overflow-clip", className)}>
      <Icon
        data-slot="spinner"
        {...(decorative ? { "aria-hidden": true } : { role: "status", "aria-label": "Loading" })}
        className={cn("size-full", spinning && "motion-safe:animate-spin")}
        {...props}
      />
    </span>
  )
}

export { Spinner }
