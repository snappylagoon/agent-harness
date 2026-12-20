
export type ScrollMetrics = { readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number };
export type ScrollEdges = { readonly top: boolean; readonly bottom: boolean };

const SLACK = 1;
export const NO_EDGES: ScrollEdges = { top: false, bottom: false };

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

export function fadeGradient({ top, bottom }: Feather, inset = 0, axis: FadeAxis = "y"): string | undefined {
  if (top <= 0 && bottom <= 0) {
    return undefined;
  }
  const head = inset > 0 && top > 0 ? `#000 0px, #000 ${px(inset)}, transparent ${px(inset)}, #000 ${px(inset + top)}` : `transparent, #000 ${px(top)}`;
  const from = top > 0 ? head : "#000, #000";
  const to = bottom > 0 ? `#000 calc(100% - ${px(bottom)}), transparent` : "#000, #000";
  return `linear-gradient(${axis === "y" ? "to bottom" : "to right"}, ${from}, ${to})`;
}

export const fadeMaskFor = (metrics: ScrollMetrics, size = FEATHER_SIZE, inset = 0, axis: FadeAxis = "y"): string | undefined => fadeGradient(feather(metrics, size, inset), inset, axis);

export function fadeMask(edges: ScrollEdges, size = FEATHER_SIZE, inset = 0): string | undefined {
  return fadeGradient({ top: edges.top ? size : 0, bottom: edges.bottom ? size : 0 }, inset);
}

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
