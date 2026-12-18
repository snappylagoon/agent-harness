import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef } from "react";

import { beginResizeHold, ResizeHoldKind } from "./ResizeHold";

// One drag of a panel edge that never touches React state. `pointermove` only stores the latest x; once per frame (requestAnimationFrame) the
// session's `resize(x)` writes the width straight on the DOM nodes it holds. React state, storage and shared CSS variables are written once, in
// the session's `finish(x)`, at pointer up. While the drag runs the resize hold (`ResizeHold.ts`) is on, so the dock, the native browser and the
// terminal wait for it to end.
//
// States and transitions (the pure `reduceResizeDrag`; any other pair is a stale event and changes nothing):
//
//   state     event                                              next
//   idle      Start                                              dragging (pointer id kept)
//   dragging  Move (same pointer)                                dragging (the shell keeps the latest x)
//   dragging  Finish (pointer up of the same pointer)            idle: `finish(x)` commits
//   dragging  Abandon (pointer cancel, lost capture, blur, tab hidden, unmount; a pointer id must match when given)
//                                                                idle: `cancel()` puts the old width back
//   dragging  Start                                              dragging (a second press on the handle is stale)

export const ResizeDragPhase = { Idle: "idle", Dragging: "dragging" } as const;
export type ResizeDragPhase = (typeof ResizeDragPhase)[keyof typeof ResizeDragPhase];

export type ResizeDragState =
  | { readonly phase: typeof ResizeDragPhase.Idle }
  | { readonly phase: typeof ResizeDragPhase.Dragging; readonly pointerId: number | undefined };

export const ResizeDragEventKind = { Start: "start", Move: "move", Finish: "finish", Abandon: "abandon" } as const;
export type ResizeDragEventKind = (typeof ResizeDragEventKind)[keyof typeof ResizeDragEventKind];

export type ResizeDragEvent =
  | { readonly kind: typeof ResizeDragEventKind.Start; readonly pointerId: number | undefined }
  | { readonly kind: typeof ResizeDragEventKind.Move | typeof ResizeDragEventKind.Finish; readonly pointerId: number | undefined }
  /** `pointerId` is absent for events with no pointer (blur, hidden, unmount): they always apply. */
  | { readonly kind: typeof ResizeDragEventKind.Abandon; readonly pointerId?: number | undefined };

export const IDLE_DRAG: ResizeDragState = { phase: ResizeDragPhase.Idle };

export function reduceResizeDrag(state: ResizeDragState, event: ResizeDragEvent): ResizeDragState {
  switch (state.phase) {
    case ResizeDragPhase.Idle:
      return event.kind === ResizeDragEventKind.Start ? { phase: ResizeDragPhase.Dragging, pointerId: event.pointerId } : state;
    case ResizeDragPhase.Dragging:
      switch (event.kind) {
        case ResizeDragEventKind.Finish:
          return event.pointerId === state.pointerId ? IDLE_DRAG : state;
        case ResizeDragEventKind.Abandon:
          return "pointerId" in event && event.pointerId !== undefined && event.pointerId !== state.pointerId ? state : IDLE_DRAG;
        default:
          return state; // Move keeps the state (the shell stores the x); a second Start is stale
      }
  }
}

/** A transparent full-viewport layer for the length of a drag: a native embed or webview under the pointer cannot swallow the pointer up. */
export const DRAG_OVERLAY_SLOT = "resize-drag-overlay";
function showDragOverlay(): HTMLElement {
  const overlay = document.createElement("div");
  overlay.setAttribute("data-slot", DRAG_OVERLAY_SLOT);
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:transparent;cursor:col-resize";
  document.body.appendChild(overlay);
  return overlay;
}

/** What a drag does to the page. `resize` runs at most once per frame; `finish` once at pointer up; `cancel` once when the drag is abandoned. */
export type ResizeSession = {
  /** Write the width for pointer x on the DOM nodes (a style write). No React state, no storage. */
  readonly resize: (x: number) => void;
  /** The pointer is released at x: write the final width and commit it (state, storage, shared variables). */
  readonly finish: (x: number) => void;
  /** The drag is abandoned: put back what the drag started with. */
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
  readonly element: HTMLElement;
  readonly endHold: () => void;
  readonly detach: () => void;
  frame: number | null;
  pendingX: number | null;
};

/**
 * The handlers of one drag handle. `begin` runs on the primary-button press and returns the session (or null to ignore the press); it reads the
 * nodes it will write and the start width then. A press, the frames, the end paths and the unmount are all that touch the page.
 */
export function useResizeDrag(begin: (event: ReactPointerEvent<HTMLElement>) => ResizeSession | null, options: { readonly kind?: ResizeHoldKind } = {}): ResizeDragHandlers {
  const kind = options.kind ?? ResizeHoldKind.Other;
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const run = useRef<Run | null>(null);

  const stop = useCallback((event: ResizeDragEvent & { readonly kind: typeof ResizeDragEventKind.Finish | typeof ResizeDragEventKind.Abandon }, x: number | null) => {
    const current = run.current;
    if (current === null) {
      return;
    }
    const next = reduceResizeDrag(current.drag, event);
    if (next.phase !== ResizeDragPhase.Idle) {
      return; // a stale event, or another pointer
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
      // The hold ends after the commit, so what waited for it sees the final width.
      current.endHold();
    }
  }, []);

  // A drag still running when the handle goes away is abandoned.
  useEffect(() => () => stop({ kind: ResizeDragEventKind.Abandon }, null), [stop]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return;
      }
      // A run still held at a new press lost its end events (its handle went away under it): it is abandoned first.
      stop({ kind: ResizeDragEventKind.Abandon }, null);
      const element = event.currentTarget;
      const state = reduceResizeDrag(IDLE_DRAG, { kind: ResizeDragEventKind.Start, pointerId: event.pointerId });
      const session = beginRef.current(event);
      if (session === null) {
        return;
      }
      const endHold = beginResizeHold(kind);
      const overlay = showDragOverlay();
      const abandon = (): void => stop({ kind: ResizeDragEventKind.Abandon }, null);
      const onHidden = (): void => {
        if (document.visibilityState === "hidden") {
          abandon();
        }
      };
      window.addEventListener("blur", abandon);
      document.addEventListener("visibilitychange", onHidden);
      document.body.style.setProperty("user-select", "none");
      document.body.style.setProperty("cursor", "col-resize");
      const pointerId = event.pointerId;
      const detach = (): void => {
        window.removeEventListener("blur", abandon);
        document.removeEventListener("visibilitychange", onHidden);
        document.body.style.removeProperty("user-select");
        document.body.style.removeProperty("cursor");
        overlay.remove();
        try {
          element.releasePointerCapture(pointerId);
        } catch {
          // The capture is already gone, or this DOM has none.
        }
      };
      run.current = { drag: state, session, element, endHold, detach, frame: null, pendingX: null };
      try {
        element.setPointerCapture(pointerId);
      } catch {
        // No capture (a test DOM): the drag still follows the events it gets.
      }
    },
    [stop, kind],
  );

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const current = run.current;
    if (current === null) {
      return;
    }
    const state = current.drag;
    if (state.phase !== ResizeDragPhase.Dragging || state.pointerId !== event.pointerId) {
      return; // another pointer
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
