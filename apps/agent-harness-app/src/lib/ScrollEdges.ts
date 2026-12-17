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

export type Feather = { readonly top: number; readonly bottom: number };
export const NO_FEATHER: Feather = { top: 0, bottom: 0 };
export const FEATHER_SIZE = 24;
export type FadeAxis = "y" | "x";

/**
 * THE RULE of every feathered scroll box: an edge feathers only while content is hidden beyond it, and its feather shrinks as the edge comes near. The top feather is
 * `min(size, scrollTop)` px, the bottom one `min(size, scrollHeight - clientHeight - scrollTop)` px; a feather of `SLACK` px or less counts as none (sub-pixel positions), a box that
 * fits its content has none, and when the two cannot both fit below the `inset` (a box shorter than two feathers) they shrink together, so they never overlap. Pure; `ScrollMetrics` names
 * the vertical sides, a horizontal box passes its `scrollLeft`, `clientWidth` and `scrollWidth` the same way.
 */
export function feather({ scrollTop, clientHeight, scrollHeight }: ScrollMetrics, size = FEATHER_SIZE, inset = 0): Feather {
  const range = scrollHeight - clientHeight;
  if (range <= SLACK) {
    return NO_FEATHER;
  }
  const position = Math.min(Math.max(scrollTop, 0), range);
  const above = Math.min(size, position);
  const below = Math.min(size, range - position);
  let top = above > SLACK ? above : 0;
  let bottom = below > SLACK ? below : 0;
  const room = Math.max(0, clientHeight - inset);
  if (top + bottom > room) {
    const scale = room / (top + bottom);
    top *= scale;
    bottom *= scale;
  }
  return { top, bottom };
}

const px = (value: number): string => `${Math.round(value * 100) / 100}px`;

/** The mask of a feather: undefined when neither edge feathers. `inset` keeps that many pixels at the start fully visible (a locked table header) and starts the top feather below them. `axis` x fades the left and right edges. */
export function fadeGradient({ top, bottom }: Feather, inset = 0, axis: FadeAxis = "y"): string | undefined {
  if (top <= 0 && bottom <= 0) {
    return undefined;
  }
  const head = inset > 0 && top > 0 ? `#000 0px, #000 ${px(inset)}, transparent ${px(inset)}, #000 ${px(inset + top)}` : `transparent, #000 ${px(top)}`;
  const from = top > 0 ? head : "#000, #000";
  const to = bottom > 0 ? `#000 calc(100% - ${px(bottom)}), transparent` : "#000, #000";
  return `linear-gradient(${axis === "y" ? "to bottom" : "to right"}, ${from}, ${to})`;
}

/** The mask for scroll metrics: `feather` then `fadeGradient`. */
export const fadeMaskFor = (metrics: ScrollMetrics, size = FEATHER_SIZE, inset = 0, axis: FadeAxis = "y"): string | undefined => fadeGradient(feather(metrics, size, inset), inset, axis);

/** A mask that fades the edges that have more content, each at full `size`; undefined when neither does. Prefer `fadeMaskFor`, which eases the feather out near an edge. */
export function fadeMask(edges: ScrollEdges, size = FEATHER_SIZE, inset = 0): string | undefined {
  return fadeGradient({ top: edges.top ? size : 0, bottom: edges.bottom ? size : 0 }, inset);
}

/**
 * The mask style of a scroll box that feathers its edges (`fadeMask`) but keeps its scrollbar clear: the feather covers the content, and one more layer, a solid strip `gutter` pixels wide at the
 * right edge (the bottom edge for axis x), is added to it (`mask-composite: add`), so the scrollbar is not faded with the rows. `gutter` is the width of the scrollbar (0 when it takes no room). Undefined when nothing fades.
 */
export function fadeMaskStyle(mask: string | undefined, gutter: number, axis: FadeAxis = "y"): Record<string, string> | undefined {
  if (mask === undefined) {
    return undefined;
  }
  if (gutter <= 0) {
    return { maskImage: mask, WebkitMaskImage: mask };
  }
  const image = `${mask}, linear-gradient(#000, #000)`;
  const size = axis === "y" ? `100% 100%, ${gutter}px 100%` : `100% 100%, 100% ${gutter}px`;
  const position = axis === "y" ? "0 0, 100% 0" : "0 0, 0 100%";
  return { maskImage: image, WebkitMaskImage: image, maskSize: size, WebkitMaskSize: size, maskPosition: position, WebkitMaskPosition: position, maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat", maskComposite: "add", WebkitMaskComposite: "source-over" };
}
