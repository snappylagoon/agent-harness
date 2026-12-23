import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";

import { HeaderPosition, headerPosition } from "../markdown/HeaderPosition";


const VIEWPORT_SELECTOR = "[data-slot=message-scroller-viewport]";

/** The height transition of a drawer panel (`ANIMATED_PANEL` in `WorkDrawer.tsx` spells the same number as `duration-200`). */
export const DRAWER_ANIMATION_MS = 200;
const ANCHOR_HOLD_MS = DRAWER_ANIMATION_MS + 100;
const anchorHolds = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * Turns the browser's scroll anchoring off for the length of a drawer's open or close.
 * While the panel grows, Chrome picks a node below it as the anchor and scrolls to keep that node still: the drawer header and the message above it
 * then slide up by the growth, and slide back when it closes. The anchoring stays on the rest of the time, where it keeps the view still when older turns are added above.
 */
export function holdScrollAnchor(viewport: HTMLElement): void {
  const pending = anchorHolds.get(viewport);
  if (pending !== undefined) clearTimeout(pending);
  viewport.style.overflowAnchor = "none";
  anchorHolds.set(viewport, setTimeout(() => {
    viewport.style.removeProperty("overflow-anchor");
    anchorHolds.delete(viewport);
  }, ANCHOR_HOLD_MS));
}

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

/** The most room a drawer leaves for what follows it in its turn: the footer row (Stop, actions), not a whole answer. */
export const DRAWER_TAIL_MAX = 96;
/** Set on an open drawer; the height cap of its steps list takes it off (`WorkDrawer.tsx`). */
export const DRAWER_TAIL = "--work-drawer-after";

/**
 * How tall the rest of the turn is under a drawer. The steps list leaves this room, so that at the end of the chat
 * the whole drawer fits and its header does not stick over the first steps.
 */
export function drawerTail(drawerBottom: number, contentBottoms: readonly number[]): number {
  return Math.min(DRAWER_TAIL_MAX, Math.max(0, Math.ceil(Math.max(drawerBottom, ...contentBottoms) - drawerBottom)));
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
    const turn = root.closest<HTMLElement>("article");
    const content = root.closest<HTMLElement>("[data-slot=message-scroller-content]");

    let frame: number | null = null;
    const measure = (): void => {
      frame = null;
      const paddingTop = Number.parseFloat(getComputedStyle(viewport).paddingTop) || 0;
      const nextTop = -paddingTop;
      setStickyTop((previous) => (previous === nextTop ? previous : nextTop));
      const bounds = root.getBoundingClientRect();
      if (turn !== null) {
        const padding = content === null ? 0 : Number.parseFloat(getComputedStyle(content).paddingBottom) || 0;
        const bottoms = Array.from(turn.children, (child) => child.getBoundingClientRect().bottom);
        root.style.setProperty(DRAWER_TAIL, `${drawerTail(bounds.bottom, [Math.max(bounds.bottom, ...bottoms) + padding])}px`);
      }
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
    if (turn !== null) observer?.observe(turn);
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
    const root = rootRef.current;
    const viewport = root === null ? null : findWorkDrawerViewport(root);
    if (viewport !== null) holdScrollAnchor(viewport);
    if (!next && open) {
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
