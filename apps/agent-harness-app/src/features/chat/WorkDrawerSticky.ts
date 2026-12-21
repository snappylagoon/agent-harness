import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";

import { HeaderPosition, headerPosition } from "../markdown/HeaderPosition";


const VIEWPORT_SELECTOR = "[data-slot=message-scroller-viewport]";

export function workDrawerScrollTop(
  drawerRectTop: number,
  viewportRectTop: number,
  viewportScrollTop: number,
  viewportPaddingTop: number,
): number {
  return Math.max(0, viewportScrollTop + drawerRectTop - viewportRectTop - viewportPaddingTop);
}

export function isDrawerTopAboveViewport(
  drawerRectTop: number,
  viewportRectTop: number,
  viewportPaddingTop: number,
): boolean {
  return drawerRectTop < viewportRectTop + viewportPaddingTop - 1;
}

export function findWorkDrawerViewport(element: HTMLElement): HTMLElement | null {
  const marked = element.closest<HTMLElement>(VIEWPORT_SELECTOR);
  if (marked !== null) return marked;
  let parent = element.parentElement;
  while (parent !== null) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
    parent = parent.parentElement;
  }
  return null;
}

export function useStickyWorkDrawer(open: boolean): {
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly position: HeaderPosition;
  readonly triggerStyle: CSSProperties | undefined;
  readonly onOpenChange: (next: boolean, setOpen: (value: boolean) => void) => void;
} {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [position, setPosition] = useState<HeaderPosition>(HeaderPosition.Flow);
  const [stickyTop, setStickyTop] = useState<number | null>(null);
  const restorePending = useRef(false);

  useEffect(() => {
    if (!open) {
      setPosition(HeaderPosition.Flow);
      setStickyTop(null);
      return;
    }
    const root = rootRef.current;
    const trigger = triggerRef.current;
    if (root === null || trigger === null) return;
    const viewport = findWorkDrawerViewport(root);
    if (viewport === null) return;

    let frame: number | null = null;
    const measure = (): void => {
      frame = null;
      const paddingTop = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
      const nextTop = -paddingTop;
      setStickyTop((previous) => (previous === nextTop ? previous : nextTop));
      const bounds = root.getBoundingClientRect();
      const triggerHeight = trigger.getBoundingClientRect().height;
      const viewportTop = viewport.getBoundingClientRect().top;
      const nextPosition = headerPosition(bounds.top, bounds.bottom, triggerHeight, viewportTop);
      setPosition((previous) => (previous === nextPosition ? previous : nextPosition));
    };
    const schedule = (): void => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };

    viewport.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    observer?.observe(trigger);
    observer?.observe(viewport);
    measure();

    return () => {
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open || !restorePending.current) return;
    restorePending.current = false;
    const root = rootRef.current;
    const trigger = triggerRef.current;
    if (root === null || trigger === null) return;
    const viewport = findWorkDrawerViewport(root);
    if (viewport !== null) {
      const paddingTop = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
      const viewTop = viewport.getBoundingClientRect().top;
      const rootTop = root.getBoundingClientRect().top;
      const target = workDrawerScrollTop(rootTop, viewTop, viewport.scrollTop, paddingTop);
      if (isDrawerTopAboveViewport(rootTop, viewTop, paddingTop) || Math.abs(viewport.scrollTop - target) > 1) {
        if (typeof viewport.scrollTo === "function") {
          viewport.scrollTo({ top: target, behavior: "instant" });
        } else {
          viewport.scrollTop = target;
        }
      }
    }
    trigger.focus({ preventScroll: true });
  }, [open]);

  const onOpenChange = (next: boolean, setOpen: (value: boolean) => void): void => {
    if (!next && open) {
      const root = rootRef.current;
      const viewport = root === null ? null : findWorkDrawerViewport(root);
      if (root !== null && viewport !== null) {
        const paddingTop = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
        const viewTop = viewport.getBoundingClientRect().top;
        const rootTop = root.getBoundingClientRect().top;
        restorePending.current = isDrawerTopAboveViewport(rootTop, viewTop, paddingTop);
      } else {
        restorePending.current = false;
      }
    } else {
      restorePending.current = false;
    }
    setOpen(next);
  };

  return {
    rootRef,
    triggerRef,
    position,
    triggerStyle: open && stickyTop !== null ? { top: `${stickyTop}px` } : undefined,
    onOpenChange,
  };
}
