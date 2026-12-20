import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"

import { useFadeScroll } from "../../lib/useFadeScroll"
import type { FadeScrollOptions } from "../../lib/useFadeScroll"

const SLOT = { "data-slot": "fade-scroll" }

type FadeScrollProps = useRender.ComponentProps<"div"> & Pick<FadeScrollOptions<HTMLDivElement>, "axis" | "size" | "inset" | "gutter" | "enabled">

function FadeScroll({ axis = "y", size, inset, gutter, enabled, ref, style, onScroll, render, ...props }: FadeScrollProps) {
  const fade = useFadeScroll<HTMLDivElement>({ axis, size, inset, gutter, enabled, ref, style, onScroll })
  return useRender({
    defaultTagName: "div",
    render,
    ref: fade.ref,
    props: mergeProps<"div">({ style: fade.style, onScroll: fade.onScroll, ...fade.attributes, ...SLOT }, props),
  })
}

export { FadeScroll }
