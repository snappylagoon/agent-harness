import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef } from "react";

import { beginResizeHold } from "./ResizeHold";

// One drag of a panel edge that never touches React state. `pointermove` only stores the latest x; once per frame (requestAnimationFrame) the
// session's `resize(x)` writes an inline `width` (px) on the narrow boxes of the panel only (never a custom property on a wrapper), and the flex
// layout reflows from them live. React state, storage and the width variable are written once, in the session's `finish(x)`, at pointer up, and the
// session then removes (or restores) the inline widths. A pointer shield (a transparent full-viewport layer) exists only while the phase is dragging. While the drag runs the resize hold (`ResizeHold.ts`) is on, but only what cannot follow live waits for it: the native browser panes and the
// terminal PTY size. `data-resizing` is on the session's `mark` node from the press to one frame after the end (no easing while it is on).
//
// States and transitions (the pure `reduceResizeDrag`; any other pair is a stale event and changes nothing):
//
//   state     event                                              next
//   idle      Start                                              dragging (pointer id kept)
//   dragging  Move (same pointer)                                dragging (the shell keeps the latest x)
//   dragging  Finish (pointer up of the same pointer)            settling: `finish(x)` commits
//   dragging  Abandon (pointer cancel, lost capture, blur, tab hidden, Escape, unmount; a pointer id must match when given)
//                                                                settling: `cancel()` puts the old width back
//   dragging  Start                                              dragging (a second press on the handle is stale)
//   settling  Settled (the frame after the end)                  idle: `data-resizing` goes
//   settling  Start                                              dragging (the pending removal is done at once, the new drag marks again)
//   settling  Move, Finish, Abandon                              settling (stale)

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
  /** `pointerId` is absent for events with no pointer (blur, hidden, unmount): they always apply. */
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
          return state; // Move keeps the state (the shell stores the x); a second Start is stale
      }
    case ResizeDragPhase.Settling:
      if (event.kind === ResizeDragEventKind.Settled) return IDLE_DRAG;
      if (event.kind === ResizeDragEventKind.Start) return { phase: ResizeDragPhase.Dragging, pointerId: event.pointerId };
      return state;
  }
}

/** The pointer shield: a transparent full-viewport layer for the dragging phase only: a native embed, iframe or webview under the pointer cannot swallow the pointer up. */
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

/** What a drag does to the page. `resize` runs at most once per frame; `finish` once at pointer up; `cancel` once when the drag is abandoned. */
export type ResizeSession = {
  /** The node that carries `data-resizing` (no easing) from the press to one frame after the end. */
  readonly mark?: HTMLElement | null | undefined;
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
  readonly mark: HTMLElement | null;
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
export function useResizeDrag(begin: (event: ReactPointerEvent<HTMLElement>) => ResizeSession | null): ResizeDragHandlers {
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const run = useRef<Run | null>(null);
  // The settling phase: the mark stays one frame past the end so the width the commit sets is not eased towards. `flush` does the Settled step now.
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

  // A drag still running when the handle goes away is abandoned, and nothing is left marked.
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
      // A run still held at a new press lost its end events (its handle went away under it): it is abandoned first.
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
          // The capture is already gone, or this DOM has none.
        }
      };
      run.current = { drag: state, session, mark, element, endHold, detach, frame: null, pendingX: null };
      try {
        element.setPointerCapture(pointerId);
      } catch {
        // No capture (a test DOM): the drag still follows the events it gets.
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
