import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, Ref, UIEvent } from "react";

import { FEATHER_SIZE, NO_FEATHER, fadeGradient, fadeMaskStyle, feather } from "./ScrollEdges";
import type { FadeAxis, Feather, ScrollEdges } from "./ScrollEdges";

// The one implementation behind every scroll box with feathered edges (`FadeScroll` and the primitives that render their own element: the chat history viewport, cmdk's list, the
// Base UI scroll area). The rule lives in `ScrollEdges.ts` (`feather`); this file measures, in one pass, and keeps the mask current.

export type FadeScrollOptions<E extends HTMLElement> = {
  /** `y` (default) fades the top and bottom edges, `x` the left and right ones. */
  readonly axis?: FadeAxis;
  /** The feather in pixels (default 24). */
  readonly size?: number;
  /** Pixels at the start that stay clear (a locked header), or a function that measures them (a header stuck at the top right now). It runs in the same pass as the other reads. */
  readonly inset?: number | ((node: E) => number);
  /** `stable` (default, vertical only) reserves the scrollbar's room always, so the feather's clear strip and the content do not move when it appears. */
  readonly gutter?: "stable" | "auto";
  /** A CSS selector: the nearest matching ancestor gets `--feather-top`/`--feather-bottom` (0 to 1) and the measured `--scrollbar-gutter` in pixels, so decorations and sibling overlays align with the scrollport. */
  readonly scope?: string;
  /** Off: no mask, no listeners (a scroll box that fades only sometimes). */
  readonly enabled?: boolean;
  /** The caller's ref (function or object): it gets the node too. */
  readonly ref?: Ref<E> | undefined;
  readonly style?: CSSProperties | undefined;
  readonly onScroll?: ((event: UIEvent<E>) => void) | undefined;
};

type Measured = { readonly feather: Feather; readonly inset: number; readonly gutter: number };
const NONE: Measured = { feather: NO_FEATHER, inset: 0, gutter: 0 };
const same = (a: Measured, b: Measured): boolean => a.feather.top === b.feather.top && a.feather.bottom === b.feather.bottom && a.inset === b.inset && a.gutter === b.gutter;

/** All the reads of one update, in one pass: the scroll metrics, the stuck inset and the scrollbar's width. */
function measure<E extends HTMLElement>(node: E, axis: FadeAxis, size: number, inset: number | ((node: E) => number)): Measured {
  const vertical = axis === "y";
  const metrics = vertical
    ? { scrollTop: node.scrollTop, clientHeight: node.clientHeight, scrollHeight: node.scrollHeight }
    : { scrollTop: node.scrollLeft, clientHeight: node.clientWidth, scrollHeight: node.scrollWidth };
  const start = typeof inset === "function" ? inset(node) : inset;
  const gutter = vertical ? node.offsetWidth - node.clientWidth : node.offsetHeight - node.clientHeight;
  const sizes = feather(metrics, size, start);
  return { feather: sizes, inset: sizes.top > 0 ? start : 0, gutter: Math.max(0, gutter) };
}

export function useFadeScroll<E extends HTMLElement = HTMLDivElement>({ axis = "y", size = FEATHER_SIZE, inset = 0, gutter = "stable", enabled = true, scope, ref: forwardedRef, style, onScroll }: FadeScrollOptions<E> = {}) {
  const [node, setNode] = useState<E | null>(null);
  const [measured, setMeasured] = useState<Measured>(NONE);
  const options = useRef({ axis, size, inset });
  options.current = { axis, size, inset };
  const frame = useRef<number | null>(null);

  const update = useCallback((): void => {
    if (node === null) {
      return;
    }
    const { axis: a, size: s, inset: i } = options.current;
    const next = measure(node, a, s, i);
    setMeasured((previous) => (same(previous, next) ? previous : next));
  }, [node]);
  /** One update per frame, however many scrolls, resizes and mutations come before it. */
  const schedule = useCallback((): void => {
    if (typeof requestAnimationFrame === "undefined") {
      update();
    } else if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        update();
      });
    }
  }, [update]);

  // the first measure is synchronous, so the first paint has the right mask
  useLayoutEffect(() => {
    if (enabled) {
      update();
    }
  }, [enabled, update, axis, size, inset]);
  useEffect(() => {
    if (!enabled || node === null) {
      return;
    }
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const watchContent = (): void => {
      for (const child of node.children) {
        sizes?.observe(child);
      }
    };
    sizes?.observe(node);
    watchContent();
    const changes = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      watchContent();
      schedule();
    });
    changes?.observe(node, { childList: true, subtree: true });
    return () => {
      sizes?.disconnect();
      changes?.disconnect();
      if (frame.current !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(frame.current);
      }
      frame.current = null;
    };
  }, [enabled, node, schedule]);

  // the scope follows the measured feather: 0 at an edge, growing to 1 at `size` away from it
  useEffect(() => {
    const target = enabled && scope !== undefined ? node?.closest<HTMLElement>(scope) ?? null : null;
    if (target === null) {
      return;
    }
    target.style.setProperty("--feather-top", String(Math.min(1, measured.feather.top / size)));
    target.style.setProperty("--feather-bottom", String(Math.min(1, measured.feather.bottom / size)));
    target.style.setProperty("--scrollbar-gutter", `${measured.gutter}px`);
    return () => {
      target.style.removeProperty("--feather-top");
      target.style.removeProperty("--feather-bottom");
      target.style.removeProperty("--scrollbar-gutter");
    };
  }, [enabled, scope, node, measured.feather.top, measured.feather.bottom, measured.gutter, size]);

  const ref = useCallback((next: E | null): void => {
    setNode(next);
    if (typeof forwardedRef === "function") {
      forwardedRef(next);
    } else if (forwardedRef) {
      forwardedRef.current = next;
    }
  }, [forwardedRef]);
  const handleScroll = useCallback((event: UIEvent<E>): void => {
    onScroll?.(event);
    if (enabled) {
      schedule();
    }
  }, [enabled, onScroll, schedule]);

  const edges: ScrollEdges = enabled ? { top: measured.feather.top > 0, bottom: measured.feather.bottom > 0 } : { top: false, bottom: false };
  const merged = useMemo((): CSSProperties | undefined => {
    if (!enabled) {
      return style;
    }
    const room: CSSProperties = axis === "y" && gutter === "stable" ? { scrollbarGutter: "stable" } : {};
    const mask = fadeMaskStyle(fadeGradient(measured.feather, measured.inset, axis), measured.gutter, axis);
    const out = { ...style, ...room, ...mask };
    return Object.keys(out).length === 0 ? undefined : out;
  }, [enabled, style, axis, gutter, measured]);
  const attributes = { "data-fade-top": edges.top ? "" : undefined, "data-fade-bottom": edges.bottom ? "" : undefined } as const;
  return { ref, style: merged, onScroll: handleScroll, edges, attributes, update };
}
