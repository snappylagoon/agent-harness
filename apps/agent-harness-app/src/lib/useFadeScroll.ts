import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, Ref, UIEvent } from "react";

import { FEATHER_SIZE, NO_FEATHER, fadeGradient, fadeMaskStyle, feather } from "./ScrollEdges";
import type { FadeAxis, Feather, ScrollEdges } from "./ScrollEdges";


export type FadeScrollOptions<E extends HTMLElement> = {
  readonly axis?: FadeAxis;
  readonly size?: number;
  readonly inset?: number | ((node: E) => number);
  /** 0..1: how much a sticky header covers the top edge; the top feather fades out by that much. */
  readonly cover?: (node: E) => number;
  readonly gutter?: "stable" | "auto";
  readonly scope?: string;
  readonly enabled?: boolean;
  readonly ref?: Ref<E> | undefined;
  readonly style?: CSSProperties | undefined;
  readonly onScroll?: ((event: UIEvent<E>) => void) | undefined;
};

type Measured = { readonly feather: Feather; readonly inset: number; readonly gutter: number; readonly cover: number };
const NONE: Measured = { feather: NO_FEATHER, inset: 0, gutter: 0, cover: 0 };
const same = (a: Measured, b: Measured): boolean => a.feather.top === b.feather.top && a.feather.bottom === b.feather.bottom && a.inset === b.inset && a.gutter === b.gutter && a.cover === b.cover;

function measure<E extends HTMLElement>(node: E, axis: FadeAxis, size: number, inset: number | ((node: E) => number), coverOf?: (node: E) => number): Measured {
  const vertical = axis === "y";
  const metrics = vertical
    ? { scrollTop: node.scrollTop, clientHeight: node.clientHeight, scrollHeight: node.scrollHeight }
    : { scrollTop: node.scrollLeft, clientHeight: node.clientWidth, scrollHeight: node.scrollWidth };
  const start = typeof inset === "function" ? inset(node) : inset;
  const gutter = vertical ? node.offsetWidth - node.clientWidth : node.offsetHeight - node.clientHeight;
  const cover = coverOf === undefined ? 0 : Math.min(1, Math.max(0, Math.round(coverOf(node) * 100) / 100));
  const full = feather(metrics, size, start);
  const sizes = cover === 0 ? full : { top: full.top * (1 - cover), bottom: full.bottom };
  return { feather: sizes, inset: sizes.top > 0 ? start : 0, gutter: Math.max(0, gutter), cover };
}

export function useFadeScroll<E extends HTMLElement = HTMLDivElement>({ axis = "y", size = FEATHER_SIZE, inset = 0, cover, gutter = "stable", enabled = true, scope, ref: forwardedRef, style, onScroll }: FadeScrollOptions<E> = {}) {
  const [node, setNode] = useState<E | null>(null);
  const [measured, setMeasured] = useState<Measured>(NONE);
  const options = useRef({ axis, size, inset, cover });
  options.current = { axis, size, inset, cover };
  const frame = useRef<number | null>(null);

  const update = useCallback((): void => {
    if (node === null) {
      return;
    }
    const { axis: a, size: s, inset: i, cover: c } = options.current;
    const next = measure(node, a, s, i, c);
    setMeasured((previous) => (same(previous, next) ? previous : next));
  }, [node]);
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

  useEffect(() => {
    const target = enabled && scope !== undefined ? node?.closest<HTMLElement>(scope) ?? null : null;
    if (target === null) {
      return;
    }
    target.style.setProperty("--feather-top", String(Math.min(1, measured.feather.top / size)));
    target.style.setProperty("--feather-bottom", String(Math.min(1, measured.feather.bottom / size)));
    target.style.setProperty("--scrollbar-gutter", `${measured.gutter}px`);
    target.style.setProperty("--feather-cover", String(measured.cover));
    return () => {
      target.style.removeProperty("--feather-cover");
      target.style.removeProperty("--feather-top");
      target.style.removeProperty("--feather-bottom");
      target.style.removeProperty("--scrollbar-gutter");
    };
  }, [enabled, scope, node, measured.feather.top, measured.feather.bottom, measured.gutter, measured.cover, size]);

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
