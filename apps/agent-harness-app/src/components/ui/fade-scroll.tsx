import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"

import { useFadeScroll } from "../../lib/useFadeScroll"
import type { FadeScrollOptions } from "../../lib/useFadeScroll"

const SLOT = { "data-slot": "fade-scroll" }

type FadeScrollProps = useRender.ComponentProps<"div"> & Pick<FadeScrollOptions<HTMLDivElement>, "axis" | "size" | "inset" | "gutter" | "enabled">

/**
 * A scroll box with feathered edges: the one component for it (the rule is in `lib/ScrollEdges.ts`). An edge fades only while content is hidden beyond it and the feather shrinks
 * as the edge nears, so at the very top there is no top feather and at the very end no bottom one; a box that fits its content has none. The scrollbar stays clear, a vertical box
 * reserves its room (`scrollbar-gutter: stable`), and `data-fade-top` / `data-fade-bottom` say which edge feathers. `inset` keeps a locked header at the top clear.
 * A primitive that renders its own element uses `useFadeScroll` instead.
 */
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
