// Which edges of a scroll box have more content beyond them. Pure, so a table can cover it without a layout engine; the scroll fade reads it.

export type ScrollMetrics = { readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number };
export type ScrollEdges = { readonly top: boolean; readonly bottom: boolean };

/** Sub-pixel slack: fractional scroll positions must not leave a fade on at either end. */
const SLACK = 1;
export const NO_EDGES: ScrollEdges = { top: false, bottom: false };

/** `top` is true when content is hidden above, `bottom` when it is hidden below. A box that fits its content has neither. */
export function scrollEdges({ scrollTop, clientHeight, scrollHeight }: ScrollMetrics): ScrollEdges {
  if (scrollHeight - clientHeight <= SLACK) {
    return NO_EDGES;
  }
  return { top: scrollTop > SLACK, bottom: scrollTop + clientHeight < scrollHeight - SLACK };
}

export const sameEdges = (a: ScrollEdges, b: ScrollEdges): boolean => a.top === b.top && a.bottom === b.bottom;

/** A mask that fades the edges that have more content; undefined when neither does. `inset` keeps that many pixels at the top fully visible (a locked table header) and starts the top fade below them. */
export function fadeMask(edges: ScrollEdges, size = 24, inset = 0): string | undefined {
  if (!edges.top && !edges.bottom) {
    return undefined;
  }
  const top = inset > 0 ? `#000 0px, #000 ${inset}px, transparent ${inset}px, #000 ${inset + size}px` : `transparent, #000 ${size}px`;
  const from = edges.top ? top : "#000, #000";
  const to = edges.bottom ? `#000 calc(100% - ${size}px), transparent` : "#000, #000";
  return `linear-gradient(to bottom, ${from}, ${to})`;
}

/**
 * The mask style of a scroll box that feathers its edges (`fadeMask`) but keeps its scrollbar clear: the feather covers the content, and one more layer, a solid strip `gutter` pixels wide at the
 * right edge, is added to it (`mask-composite: add`), so the scrollbar is not faded with the rows. `gutter` is the width of the scrollbar (0 when it takes no room). Undefined when nothing fades.
 */
export function fadeMaskStyle(mask: string | undefined, gutter: number): Record<string, string> | undefined {
  if (mask === undefined) {
    return undefined;
  }
  if (gutter <= 0) {
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  const image = `${mask}, linear-gradient(#000, #000)`;
  const size = `100% 100%, ${gutter}px 100%`;
  const position = "0 0, 100% 0";
  return { maskImage: image, WebkitMaskImage: image, maskSize: size, WebkitMaskSize: size, maskPosition: position, WebkitMaskPosition: position, maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskComposite: "add", WebkitMaskComposite: "source-over" };
}
