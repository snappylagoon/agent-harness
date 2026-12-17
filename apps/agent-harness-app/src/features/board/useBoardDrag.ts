import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";

import { BOARD_COLUMNS, targetsOf } from "./Board";
import type { BoardColumn, BoardIssue } from "./Board";
import { DRAG_IDLE, DragEffectKind, DragEventKind, DragPhase, dragStep, edgeSpeed, slotIndexAt } from "./BoardDrag";
import type { DragEffect, DragEvent, DragState, Point } from "./BoardDrag";

// The DOM side of the drag (the rules are in BoardDrag.ts): window pointer and key listeners while a card is held, the hit test of the columns, and the
// short flight of the lifted card to its place after a drop or an Escape.

const SETTLE_MS = 200;
const SLOT_GAP_PX = 8;
/** Pointer targets that keep their own behaviour: a press on them never starts a drag. */
const OWN_CONTROLS = "select, input, textarea, a, [data-no-drag]";

export type Settle = { readonly cardId: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly flying: boolean };

export type DropHandler = (cardId: string, to: BoardColumn, index: number) => void;

/** Where a pointer is: the column (null outside all of them) and the place among its cards. The cards below the slot are moved down by it: their middles are put back first. */
export function hitTest(root: HTMLElement, point: Point, cardId: string): { column: BoardColumn | null; index: number } {
  for (const section of root.querySelectorAll<HTMLElement>("[data-column]")) {
    const box = section.getBoundingClientRect();
    if (point.x < box.left || point.x > box.right || point.y < box.top || point.y > box.bottom) {
      continue;
    }
    const middles: number[] = [];
    let shift = 0;
    for (const child of section.querySelectorAll<HTMLElement>("[data-slot=board-card], [data-slot=board-slot], [data-slot=board-ghost]")) {
      const rect = child.getBoundingClientRect();
      if (child.dataset.slot === "board-card") {
        if (child.dataset.issue !== cardId) {
          middles.push(rect.top + rect.height / 2 - shift);
        }
      } else {
        shift = rect.height + SLOT_GAP_PX;
      }
    }
    return { column: section.dataset.column as BoardColumn, index: slotIndexAt(middles, point.y) };
  }
  return { column: null, index: 0 };
}

/** Pointer drag of the cards of a board. `root` holds the columns; `onDrop` gets a drop that changes the place. */
export function useBoardDrag({ root, enabled, onDrop }: { root: RefObject<HTMLElement | null>; enabled: boolean; onDrop: DropHandler }) {
  const [drag, setDrag] = useState<DragState>(DRAG_IDLE);
  const [settle, setSettle] = useState<Settle | null>(null);
  const dragRef = useRef<DragState>(DRAG_IDLE);
  const size = useRef({ width: 0, height: 0 });
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;

  const send = useCallback((event: DragEvent) => {
    const before = dragRef.current;
    const step = dragStep(before, event);
    dragRef.current = step.state;
    setDrag(step.state);
    const effect: DragEffect = step.effect;
    if (effect.kind !== DragEffectKind.None && before.phase === DragPhase.Dragging) {
      setSettle({ cardId: before.cardId, x: before.pointer.x - before.offset.x, y: before.pointer.y - before.offset.y, width: size.current.width, height: size.current.height, flying: false });
    }
    if (effect.kind === DragEffectKind.Move) {
      dropRef.current(effect.cardId, effect.to, effect.index);
    }
  }, []);

  const active = drag.phase !== DragPhase.Idle;
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const hover = (point: Point) => {
      const current = dragRef.current;
      if (current.phase === DragPhase.Dragging && root.current !== null) {
        const hit = hitTest(root.current, point, current.cardId);
        send({ kind: DragEventKind.Hover, column: hit.column, index: hit.index });
      }
    };
    let last: Point | null = null;
    const move = (event: PointerEvent) => {
      const point = { x: event.clientX, y: event.clientY };
      last = point;
      send({ kind: DragEventKind.Move, pointer: point });
      hover(point);
    };
    // Near an edge the board scrolls: the columns sideways, the column under the pointer up and down. The slot is worked out again after each step, because the cards moved under the pointer.
    let frame = 0;
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const point = last;
      const columns = root.current;
      if (point === null || columns === null || dragRef.current.phase !== DragPhase.Dragging) {
        return;
      }
      const strip = columns.getBoundingClientRect();
      let moved = false;
      const dx = edgeSpeed(point.x, strip.left, strip.right);
      if (dx !== 0) {
        const before = columns.scrollLeft;
        columns.scrollLeft += dx;
        moved = columns.scrollLeft !== before;
      }
      for (const section of columns.querySelectorAll<HTMLElement>("[data-column]")) {
        const box = section.getBoundingClientRect();
        const cards = section.querySelector<HTMLElement>("[data-slot=board-cards]");
        if (cards !== null && point.x >= box.left && point.x <= box.right) {
          const area = cards.getBoundingClientRect();
          const dy = edgeSpeed(point.y, area.top, area.bottom);
          if (dy !== 0) {
            const before = cards.scrollTop;
            cards.scrollTop += dy;
            moved ||= cards.scrollTop !== before;
          }
          break;
        }
      }
      if (moved) {
        hover(point);
      }
    };
    frame = requestAnimationFrame(scroll);
    const release = (event: PointerEvent) => {
      hover({ x: event.clientX, y: event.clientY });
      send({ kind: DragEventKind.Release });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        send({ kind: DragEventKind.Cancel });
      }
    };
    const cancel = () => send({ kind: DragEventKind.Cancel });
    const blur = () => send({ kind: DragEventKind.Blur });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    const previous = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
      document.body.style.userSelect = previous;
    };
  }, [active, root, send]);

  // The flight: the overlay is drawn where it was released, then moves to the card that now sits in its place.
  useLayoutEffect(() => {
    if (settle === null || settle.flying) {
      return undefined;
    }
    const target = root.current?.querySelector<HTMLElement>(`[data-slot=board-card][data-issue="${CSS.escape(settle.cardId)}"]`);
    if (target === null || target === undefined) {
      setSettle(null);
      return undefined;
    }
    const box = target.getBoundingClientRect();
    setSettle({ ...settle, x: box.left, y: box.top, width: box.width, height: box.height, flying: true });
    return undefined;
  }, [settle, root]);
  const flying = settle?.flying === true;
  useEffect(() => {
    if (!flying) {
      return undefined;
    }
    const timer = setTimeout(() => setSettle(null), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [flying]);

  /** `onPointerDown` of a card. */
  const press = useCallback(
    (event: ReactPointerEvent<HTMLElement>, issue: BoardIssue, column: BoardColumn, index: number) => {
      if (!enabled || event.button !== 0 || (event.target as HTMLElement).closest(OWN_CONTROLS) !== null) {
        return;
      }
      const box = event.currentTarget.getBoundingClientRect();
      size.current = { width: box.width, height: box.height };
      setSettle(null);
      send({
        kind: DragEventKind.Press,
        cardId: issue.id,
        from: column,
        fromIndex: index,
        allowed: [column, ...targetsOf(issue).map((target) => target.id)].filter((id, at, all) => all.indexOf(id) === at && BOARD_COLUMNS.some((one) => one.id === id)),
        pointer: { x: event.clientX, y: event.clientY },
        offset: { x: event.clientX - box.left, y: event.clientY - box.top },
      });
    },
    [enabled, send],
  );

  return { drag, settle, press, cardSize: size.current };
}
