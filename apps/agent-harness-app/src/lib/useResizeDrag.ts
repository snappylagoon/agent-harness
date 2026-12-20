import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef } from "react";

import { beginResizeHold } from "./ResizeHold";


export const ResizeDragPhase = { Idle: "idle", Dragging: "dragging", Settling: "settling" } as const;
export type ResizeDragPhase = (typeof ResizeDragPhase)[keyof typeof ResizeDragPhase];

export type ResizeDragState =
  | { readonly phase: typeof ResizeDragPhase.Idle }
  | { readonly phase: typeof ResizeDragPhase.Dragging; readonly pointerId: number | undefined }
  | { readonly phase: typeof ResizeDragPhase.Settling };

export const ResizeDragEventKind = { Start: "start", Move: "move", Finish: "finish", Abandon: "abandon", Settled: "settled" } as const;
export type ResizeDragEventKind = (typeof ResizeDragEventKind)[keyof typeof ResizeDragEventKind];

export type ResizeDragEvent =
  | { readonly kind: typeof ResizeDragEventKind.Start; readonly pointerId: number | undefined }
  | { readonly kind: typeof ResizeDragEventKind.Move | typeof ResizeDragEventKind.Finish; readonly pointerId: number | undefined }
  | { readonly kind: typeof ResizeDragEventKind.Abandon; readonly pointerId?: number | undefined }
  | { readonly kind: typeof ResizeDragEventKind.Settled };

export const IDLE_DRAG: ResizeDragState = { phase: ResizeDragPhase.Idle };
export const SETTLING_DRAG: ResizeDragState = { phase: ResizeDragPhase.Settling };

export function reduceResizeDrag(state: ResizeDragState, event: ResizeDragEvent): ResizeDragState {
  switch (state.phase) {
    case ResizeDragPhase.Idle:
      return event.kind === ResizeDragEventKind.Start ? { phase: ResizeDragPhase.Dragging, pointerId: event.pointerId } : state;
    case ResizeDragPhase.Dragging:
      switch (event.kind) {
        case ResizeDragEventKind.Finish:
          return event.pointerId === state.pointerId ? SETTLING_DRAG : state;
        case ResizeDragEventKind.Abandon:
          return "pointerId" in event && event.pointerId !== undefined && event.pointerId !== state.pointerId ? state : SETTLING_DRAG;
        default:
          return state;
      }
    case ResizeDragPhase.Settling:
      if (event.kind === ResizeDragEventKind.Settled) return IDLE_DRAG;
      if (event.kind === ResizeDragEventKind.Start) return { phase: ResizeDragPhase.Dragging, pointerId: event.pointerId };
      return state;
  }
}

export const RESIZING_ATTRIBUTE = "data-resizing";
export const DRAG_OVERLAY_SLOT = "resize-drag-overlay";
function showPointerShield(): HTMLElement {
  const overlay = document.createElement("div");
  overlay.setAttribute("data-slot", DRAG_OVERLAY_SLOT);
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:transparent;cursor:col-resize;user-select:none";
  document.body.appendChild(overlay);
  return overlay;
}

export type ResizeSession = {
  readonly mark?: HTMLElement | null | undefined;
  readonly resize: (x: number) => void;
  readonly finish: (x: number) => void;
  readonly cancel: () => void;
};

export type ResizeDragHandlers = {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
};

type Run = {
  drag: ResizeDragState;
  readonly session: ResizeSession;
  readonly mark: HTMLElement | null;
  readonly element: HTMLElement;
  readonly endHold: () => void;
  readonly detach: () => void;
  frame: number | null;
  pendingX: number | null;
};

export function useResizeDrag(begin: (event: ReactPointerEvent<HTMLElement>) => ResizeSession | null): ResizeDragHandlers {
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const run = useRef<Run | null>(null);
  const settling = useRef<{ readonly mark: HTMLElement | null; readonly frame: number } | null>(null);
  const flush = useCallback(() => {
    const pending = settling.current;
    if (pending === null) {
      return;
    }
    settling.current = null;
    cancelAnimationFrame(pending.frame);
    pending.mark?.removeAttribute(RESIZING_ATTRIBUTE);
  }, []);

  const stop = useCallback((event: ResizeDragEvent & { readonly kind: typeof ResizeDragEventKind.Finish | typeof ResizeDragEventKind.Abandon }, x: number | null) => {
    const current = run.current;
    if (current === null) {
      return;
    }
    const next = reduceResizeDrag(current.drag, event);
    if (next.phase !== ResizeDragPhase.Settling) {
      return;
    }
    run.current = null;
    current.drag = next;
    if (current.frame !== null) {
      cancelAnimationFrame(current.frame);
    }
    current.detach();
    try {
      if (event.kind === ResizeDragEventKind.Finish && x !== null) {
        current.session.finish(x);
      } else {
        current.session.cancel();
      }
    } finally {
      current.endHold();
      const mark = current.mark;
      settling.current = {
        mark,
        frame: requestAnimationFrame(() => {
          settling.current = null;
          mark?.removeAttribute(RESIZING_ATTRIBUTE);
        }),
      };
    }
  }, []);

  useEffect(
    () => () => {
      stop({ kind: ResizeDragEventKind.Abandon }, null);
      flush();
    },
    [stop, flush],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return;
      }
      stop({ kind: ResizeDragEventKind.Abandon }, null);
      flush();
      const element = event.currentTarget;
      const state = reduceResizeDrag(IDLE_DRAG, { kind: ResizeDragEventKind.Start, pointerId: event.pointerId });
      const session = beginRef.current(event);
      if (session === null) {
        return;
      }
      const mark = session.mark ?? null;
      mark?.setAttribute(RESIZING_ATTRIBUTE, "true");
      const endHold = beginResizeHold();
      const overlay = showPointerShield();
      const abandon = (): void => stop({ kind: ResizeDragEventKind.Abandon }, null);
      const onHidden = (): void => {
        if (document.visibilityState === "hidden") {
          abandon();
        }
      };
      const onKey = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === "Escape") {
          abandon();
        }
      };
      window.addEventListener("blur", abandon);
      window.addEventListener("keydown", onKey);
      document.addEventListener("visibilitychange", onHidden);
      document.body.style.setProperty("user-select", "none");
      document.body.style.setProperty("cursor", "col-resize");
      const pointerId = event.pointerId;
      const detach = (): void => {
        window.removeEventListener("blur", abandon);
        window.removeEventListener("keydown", onKey);
        document.removeEventListener("visibilitychange", onHidden);
        document.body.style.removeProperty("user-select");
        document.body.style.removeProperty("cursor");
        overlay.remove();
        try {
          element.releasePointerCapture(pointerId);
        } catch {
        }
      };
      run.current = { drag: state, session, mark, element, endHold, detach, frame: null, pendingX: null };
      try {
        element.setPointerCapture(pointerId);
      } catch {
      }
    },
    [stop, flush],
  );

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const current = run.current;
    if (current === null) {
      return;
    }
    const state = current.drag;
    if (state.phase !== ResizeDragPhase.Dragging || state.pointerId !== event.pointerId) {
      return;
    }
    current.pendingX = event.clientX;
    if (current.frame === null) {
      current.frame = requestAnimationFrame(() => {
        current.frame = null;
        const x = current.pendingX;
        current.pendingX = null;
        if (x !== null && run.current === current) {
          current.session.resize(x);
        }
      });
    }
  }, []);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: (event) => stop({ kind: ResizeDragEventKind.Finish, pointerId: event.pointerId }, event.clientX),
    onPointerCancel: (event) => stop({ kind: ResizeDragEventKind.Abandon, pointerId: event.pointerId }, null),
    onLostPointerCapture: (event) => stop({ kind: ResizeDragEventKind.Abandon, pointerId: event.pointerId }, null),
  };
}
