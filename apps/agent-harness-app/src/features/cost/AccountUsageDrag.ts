import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { edgeSpeed } from "../board/BoardDrag";
import { accountDropAt, OrderEvent, OrderPhase, type AccountOrder, type AccountOrderEvent } from "./AccountOrder";

/** Rows stay in document order until release; only the ghost and insertion marker move. */
export function useAccountUsageDrag(list: RefObject<HTMLUListElement | null>, state: AccountOrder, dispatch: (event: AccountOrderEvent) => void) {
  const current = useRef(state);
  current.current = state;
  const captured = useRef<number | null>(null);
  const point = useRef({ x: 0, y: 0 });
  const ghost = useRef<HTMLDivElement>(null);
  const dragging = state.kind === OrderPhase.Dragging;

  function targetAt(x: number, y: number) {
    const root = list.current;
    const viewport = root?.parentElement;
    if (!root || !viewport) return null;
    const bounds = viewport.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
    const held = current.current;
    if (held.kind !== OrderPhase.Dragging) return null;
    const boxes = Array.from(root.children, row => {
      const rect = row.getBoundingClientRect();
      return { id: (row as HTMLElement).dataset.account!, top: rect.top, bottom: rect.bottom };
    });
    return accountDropAt(boxes, y, held.id);
  }
  function update(x: number, y: number) {
    point.current = { x, y };
    if (ghost.current) ghost.current.style.transform = `translate3d(${x + 12}px, ${y + 12}px, 0)`;
    const held = current.current;
    if (held.kind === OrderPhase.Dragging) dispatch({ kind: OrderEvent.Over, target: targetAt(x, y), pointerId: held.pointerId });
  }
  // The frame callback reads current geometry, including live usage height changes and scrolling.
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    if (!dragging) return;
    const cancel = () => dispatch({ kind: OrderEvent.Cancel, pointerId: null });
    window.addEventListener("blur", cancel);
    let frame = 0;
    function tick() {
      const viewport = list.current?.parentElement;
      const { x, y } = point.current;
      if (viewport) {
        const box = viewport.getBoundingClientRect();
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) viewport.scrollTop += edgeSpeed(y, box.top, box.bottom);
      }
      updateRef.current(x, y);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("blur", cancel);
      const root = list.current;
      const pointerId = captured.current;
      captured.current = null;
      if (pointerId !== null && root?.hasPointerCapture?.(pointerId)) root.releasePointerCapture(pointerId);
    };
  }, [dragging, dispatch, list]);
  useEffect(() => () => dispatch({ kind: OrderEvent.Cancel, pointerId: null }), [dispatch]);

  return {
    ghost,
    ghostTransform: `translate3d(${point.current.x + 12}px, ${point.current.y + 12}px, 0)`,
    start(event: PointerEvent<HTMLButtonElement>, id: string) {
      if (event.button !== 0 || current.current.kind !== OrderPhase.Idle) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      point.current = { x: event.clientX, y: event.clientY };
      list.current?.setPointerCapture?.(event.pointerId);
      captured.current = event.pointerId;
      dispatch({ kind: OrderEvent.Start, id, pointerId: event.pointerId });
    },
    move(event: PointerEvent<HTMLUListElement>) {
      if (current.current.kind !== OrderPhase.Dragging || event.pointerId !== current.current.pointerId) return;
      update(event.clientX, event.clientY);
    },
    drop(event: PointerEvent<HTMLUListElement>) {
      if (current.current.kind !== OrderPhase.Dragging || event.pointerId !== current.current.pointerId) return;
      update(event.clientX, event.clientY);
      dispatch({ kind: OrderEvent.Drop, pointerId: event.pointerId });
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    },
  };
}
