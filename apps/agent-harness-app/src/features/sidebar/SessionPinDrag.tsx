import { FolderInputIcon, PinIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { createPortal } from "react-dom";


export const PIN_DRAG_THRESHOLD = 4;
export const PIN_LINE_HEIGHT = 4;
export const PIN_LIST_ATTR = "data-session-pin-list";
export const PIN_ROW_ATTR = "data-session-pin-id";

export type PinEdge = "before" | "after";

/** `before`/`after` reorder pins; `into` groups with the target; `out` takes the source out of its folder. */
export type PinDrop = { readonly sourceId: string; readonly targetId: string; readonly edge: PinEdge | "into" | "out" };

export type PinMove = (sourceId: string, targetId: string, edge: PinEdge) => void;

type Point = { readonly x: number; readonly y: number };

export const PinDragPhase = { Idle: "idle", Pressed: "pressed", Dragging: "dragging" } as const;
export type PinDragPhase = (typeof PinDragPhase)[keyof typeof PinDragPhase];

export type PinDragState =
  | { readonly phase: typeof PinDragPhase.Idle }
  | { readonly phase: typeof PinDragPhase.Pressed; readonly sourceId: string; readonly origin: Point }
  | { readonly phase: typeof PinDragPhase.Dragging; readonly input: "pointer" | "native"; readonly sourceId: string; readonly pointer: Point; readonly drop: PinDrop | null };

export const PIN_DRAG_IDLE: PinDragState = { phase: PinDragPhase.Idle };

export const PinDragEventKind = { Press: "press", NativeStart: "native_start", Move: "move", Hover: "hover", Release: "release", Cancel: "cancel", Blur: "blur", Stale: "stale" } as const;

export type PinDragEvent =
  | { readonly kind: typeof PinDragEventKind.Press; readonly sourceId: string; readonly pointer: Point }
  | { readonly kind: typeof PinDragEventKind.NativeStart }
  | { readonly kind: typeof PinDragEventKind.Move; readonly pointer: Point }
  | { readonly kind: typeof PinDragEventKind.Hover; readonly drop: PinDrop | null }
  | { readonly kind: typeof PinDragEventKind.Release }
  | { readonly kind: typeof PinDragEventKind.Cancel }
  | { readonly kind: typeof PinDragEventKind.Blur }
  | { readonly kind: typeof PinDragEventKind.Stale };

export const PinDragEffectKind = { None: "none", Move: "move", Cancel: "cancel" } as const;

export type PinDragEffect =
  | { readonly kind: typeof PinDragEffectKind.None }
  | { readonly kind: typeof PinDragEffectKind.Move; readonly drop: PinDrop }
  | { readonly kind: typeof PinDragEffectKind.Cancel; readonly sourceId: string };

export type PinDragStep = { readonly state: PinDragState; readonly effect: PinDragEffect };

const NONE: PinDragEffect = { kind: PinDragEffectKind.None };
const stay = (state: PinDragState): PinDragStep => ({ state, effect: NONE });
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const sameDrop = (a: PinDrop | null, b: PinDrop | null): boolean => a === b || (a !== null && b !== null && a.sourceId === b.sourceId && a.targetId === b.targetId && a.edge === b.edge);

/** The pinned-row drag machine. Pressing does not lift the row until the pointer moves past the threshold, so a press stays a click. */
export function pinDragStep(state: PinDragState, event: PinDragEvent): PinDragStep {
  switch (event.kind) {
    case PinDragEventKind.Press:
      return state.phase === PinDragPhase.Idle
        ? stay({ phase: PinDragPhase.Pressed, sourceId: event.sourceId, origin: event.pointer })
        : stay(state);
    case PinDragEventKind.NativeStart:
      if (state.phase === PinDragPhase.Idle) return stay(state);
      return stay({ phase: PinDragPhase.Dragging, input: "native", sourceId: state.sourceId,
        pointer: state.phase === PinDragPhase.Pressed ? state.origin : state.pointer, drop: null });
    case PinDragEventKind.Move:
      if (state.phase === PinDragPhase.Pressed) {
        return distance(state.origin, event.pointer) < PIN_DRAG_THRESHOLD
          ? stay(state)
          : stay({ phase: PinDragPhase.Dragging, input: "pointer", sourceId: state.sourceId, pointer: event.pointer, drop: null });
      }
      return state.phase === PinDragPhase.Dragging ? stay({ ...state, pointer: event.pointer }) : stay(state);
    case PinDragEventKind.Hover:
      if (state.phase !== PinDragPhase.Dragging) {
        return stay(state);
      }
      return sameDrop(state.drop, event.drop) ? stay(state) : stay({ ...state, drop: event.drop });
    case PinDragEventKind.Release:
      if (state.phase === PinDragPhase.Dragging) {
        return {
          state: PIN_DRAG_IDLE,
          effect: state.drop === null ? { kind: PinDragEffectKind.Cancel, sourceId: state.sourceId } : { kind: PinDragEffectKind.Move, drop: state.drop },
        };
      }
      return state.phase === PinDragPhase.Pressed ? stay(PIN_DRAG_IDLE) : stay(state);
    case PinDragEventKind.Cancel:
    case PinDragEventKind.Blur:
    case PinDragEventKind.Stale:
      if (state.phase === PinDragPhase.Dragging) {
        return { state: PIN_DRAG_IDLE, effect: { kind: PinDragEffectKind.Cancel, sourceId: state.sourceId } };
      }
      return state.phase === PinDragPhase.Pressed ? stay(PIN_DRAG_IDLE) : stay(state);
    default: {
      const never: never = event;
      return never;
    }
  }
}

export type PinBox = { readonly id: string; readonly left: number; readonly right: number; readonly top: number; readonly bottom: number };

/**
 * Resolves a pointer over the pinned rows to one insertion separator, like tabs: the bottom half of a row and the
 * top half of the next row are the same separator. A pointer outside the rows' bounds, a separator that leaves the
 * source in its own place, or a source that is not among the boxes is no target (null).
 */
export function pinDropAt(boxes: readonly PinBox[], pointer: Point, sourceId: string): PinDrop | null {
  const from = boxes.findIndex((box) => box.id === sourceId);
  if (from < 0 || boxes.length === 0) {
    return null;
  }
  const left = Math.min(...boxes.map((box) => box.left));
  const right = Math.max(...boxes.map((box) => box.right));
  const top = Math.min(...boxes.map((box) => box.top));
  const bottom = Math.max(...boxes.map((box) => box.bottom));
  if (pointer.x < left || pointer.x > right || pointer.y < top || pointer.y > bottom) {
    return null;
  }
  const separator = boxes.filter((box) => box.top + (box.bottom - box.top) / 2 < pointer.y).length;
  if (separator === from || separator === from + 1) {
    return null;
  }
  if (separator >= boxes.length) {
    const last = boxes[boxes.length - 1];
    return last === undefined ? null : { sourceId, targetId: last.id, edge: "after" };
  }
  const target = boxes[separator];
  return target === undefined ? null : { sourceId, targetId: target.id, edge: "before" };
}

/** Whether a drop still names two live pinned sessions and would change their order. */
export function pinDropIsLive(ids: readonly string[], drop: PinDrop): boolean {
  const from = ids.indexOf(drop.sourceId);
  const target = ids.indexOf(drop.targetId);
  if (from < 0 || target < 0 || drop.sourceId === drop.targetId) {
    return false;
  }
  return drop.edge === "before" ? target !== from + 1 : target !== from - 1;
}

function pinRows(container: HTMLElement): readonly HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(`[${PIN_ROW_ATTR}]`));
}

export const DROP_TARGET_ATTR = "data-session-drop";

const inside = (box: Omit<PinBox, "id">, point: Point): boolean => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;

/** The grouping drop under the pointer: a target other than the source's own place, else out of its folder. */
export function groupDropAt(targets: readonly PinBox[], list: Omit<PinBox, "id">, pointer: Point, sourceId: string, home: string | null): PinDrop | null {
  if (!inside(list, pointer)) return null;
  const target = targets.find((box) => inside(box, pointer));
  if (target !== undefined) {
    return target.id === home || target.id === `session:${sourceId}` ? null : { sourceId, targetId: target.id, edge: "into" };
  }
  return home === null ? null : { sourceId, targetId: "", edge: "out" };
}

const dropTargets = (container: HTMLElement): readonly PinBox[] =>
  Array.from(container.querySelectorAll<HTMLElement>(`[${DROP_TARGET_ATTR}]`)).map((element) => {
    const box = element.getBoundingClientRect();
    return { id: element.getAttribute(DROP_TARGET_ATTR) ?? "", left: box.left, right: box.right, top: box.top, bottom: box.bottom };
  });

export type SessionGrouping = {
  readonly canDrag: (id: string) => boolean;
  /** The drop-target id of the folder that holds the session, or null. */
  readonly homeOf: (id: string) => string | null;
  readonly onDrop: (drop: PinDrop) => void;
};

export function pinBoxes(container: HTMLElement): readonly PinBox[] {
  return pinRows(container).flatMap((element) => {
    const id = element.getAttribute(PIN_ROW_ATTR);
    if (id === null) {
      return [];
    }
    const box = element.getBoundingClientRect();
    return [{ id, left: box.left, right: box.right, top: box.top, bottom: box.bottom }];
  });
}

export type PinLine = { readonly left: number; readonly top: number; readonly width: number; readonly height: number };

/** The insertion line of a drop, in viewport coordinates, centered on the separator beside the target row. */
export function pinDropLine(container: HTMLElement, drop: PinDrop): PinLine | null {
  const target = pinRows(container).find((element) => element.getAttribute(PIN_ROW_ATTR) === drop.targetId);
  if (target === undefined) {
    return null;
  }
  const box = target.getBoundingClientRect();
  const boundary = drop.edge === "before" ? box.top : box.bottom;
  return { left: box.left, top: boundary - PIN_LINE_HEIGHT / 2, width: box.width, height: PIN_LINE_HEIGHT };
}

type Source = { title: string; width: number; offsetX: number; offsetY: number };

const OWN_CONTROLS = "button, input, textarea, select, [data-no-drag]";

export type PinDragRowProps = {
  readonly draggable: false;
  readonly onDragStart: (event: ReactDragEvent<HTMLElement>) => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
};

/** Pointer drag for the pinned sessions of one list. `ids` is the displayed pinned order; rows mark themselves with `data-session-pin-id` inside a `data-session-pin-list` container. */
export function useSessionPinDrag({ ids, titleOf, onMove, grouping }: {
  readonly ids: readonly string[];
  readonly titleOf: (id: string) => string;
  readonly onMove: PinMove | undefined;
  readonly grouping?: SessionGrouping;
}) {
  const groupingRef = useRef(grouping);
  groupingRef.current = grouping;
  const [drag, setDrag] = useState<PinDragState>(PIN_DRAG_IDLE);
  const dragRef = useRef<PinDragState>(PIN_DRAG_IDLE);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const titleRef = useRef(titleOf);
  titleRef.current = titleOf;
  const moveRef = useRef(onMove);
  moveRef.current = onMove;
  const root = useRef<HTMLElement | null>(null);
  const pointerId = useRef<number | null>(null);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const source = useRef<Source>({ title: "", width: 0, offsetX: 0, offsetY: 0 });
  const guard = useRef<{ readonly stop: (event: MouseEvent) => void; timer: number | null } | null>(null);

  const disarmClickGuard = useCallback(() => {
    const held = guard.current;
    if (held === null) {
      return;
    }
    guard.current = null;
    window.removeEventListener("click", held.stop, true);
    window.removeEventListener("pointerdown", disarmClickGuard, true);
    window.removeEventListener("keydown", disarmClickGuard, true);
    if (held.timer !== null) {
      window.clearTimeout(held.timer);
    }
  }, []);
  const armClickGuard = useCallback(() => {
    if (guard.current !== null) {
      return;
    }
    const held: { readonly stop: (event: MouseEvent) => void; timer: number | null } = { stop: (event) => { event.preventDefault(); event.stopPropagation(); disarmClickGuard(); }, timer: null };
    guard.current = held;
    window.addEventListener("click", held.stop, true);
  }, [disarmClickGuard]);

  const sendRef = useRef<(event: PinDragEvent) => void>(() => undefined);

  const hover = useCallback((point: Point) => {
    const held = dragRef.current;
    if (held.phase !== PinDragPhase.Dragging) {
      return;
    }
    const container = root.current;
    const candidate = container === null ? null : pinDropAt(pinBoxes(container), point, held.sourceId);
    const group = groupingRef.current;
    const drop = candidate !== null && pinDropIsLive(idsRef.current, candidate) ? candidate
      : container === null || group === undefined ? null
      : groupDropAt(dropTargets(container), container.getBoundingClientRect(), point, held.sourceId, group.homeOf(held.sourceId));
    sendRef.current({ kind: PinDragEventKind.Hover, drop });
  }, []);

  const send = useCallback((event: PinDragEvent) => {
    const before = dragRef.current;
    const step = pinDragStep(before, event);
    dragRef.current = step.state;
    setDrag(step.state);
    if (before.phase !== PinDragPhase.Dragging && step.state.phase === PinDragPhase.Dragging) {
      armClickGuard();
    }
    if (before.phase === PinDragPhase.Dragging && step.state.phase === PinDragPhase.Idle) {
      // Escape can precede pointerup by any duration. Suppress only the trailing click,
      // never a fresh pointer or keyboard gesture.
      if (event.kind === PinDragEventKind.Cancel && before.input === "pointer") {
        window.addEventListener("pointerdown", disarmClickGuard, true);
        window.addEventListener("keydown", disarmClickGuard, true);
      } else if (guard.current !== null) {
        guard.current.timer = window.setTimeout(disarmClickGuard, 0);
      }
    }
    if (step.effect.kind === PinDragEffectKind.Move && before.phase === PinDragPhase.Dragging) {
      const drop = step.effect.drop;
      if (drop.edge === "into" || drop.edge === "out") {
        groupingRef.current?.onDrop(drop);
      } else if (pinDropIsLive(idsRef.current, drop)) {
        moveRef.current?.(drop.sourceId, drop.targetId, drop.edge as PinEdge);
      }
    }
  }, [armClickGuard, disarmClickGuard]);

  sendRef.current = send;

  useEffect(() => disarmClickGuard, [disarmClickGuard]);

  const active = drag.phase !== PinDragPhase.Idle;
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    // A dock-capable link starts native DnD, then the browser sends pointercancel.
    // Keep the gesture alive until a sidebar drop or the native drag ends elsewhere.
    const native = () => dragRef.current.phase === PinDragPhase.Dragging && dragRef.current.input === "native";
    const start = (event: DragEvent) => {
      if (!event.defaultPrevented && event.target instanceof Element && root.current?.contains(event.target)) {
        send({ kind: PinDragEventKind.NativeStart });
      }
    };
    const over = (event: DragEvent) => {
      if (!native()) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      send({ kind: PinDragEventKind.Move, pointer: pointer.current });
      hover(pointer.current);
      if (event.target instanceof Node && root.current?.contains(event.target)) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      }
    };
    const drop = (event: DragEvent) => {
      if (!native() || !(event.target instanceof Node) || !root.current?.contains(event.target)) return;
      over(event);
      send({ kind: PinDragEventKind.Release });
    };
    const end = () => { if (native()) send({ kind: PinDragEventKind.Cancel }); };
    const mine = (event: PointerEvent): boolean => !native() && (event.pointerId ?? 0) === pointerId.current;
    const move = (event: PointerEvent) => {
      if (!mine(event)) {
        return;
      }
      pointer.current = { x: event.clientX, y: event.clientY };
      send({ kind: PinDragEventKind.Move, pointer: pointer.current });
      if (dragRef.current.phase === PinDragPhase.Dragging) {
        hover(pointer.current);
      }
    };
    const release = (event: PointerEvent) => {
      if (!mine(event)) {
        return;
      }
      pointer.current = { x: event.clientX, y: event.clientY };
      hover(pointer.current);
      send({ kind: PinDragEventKind.Release });
    };
    const cancel = (event: PointerEvent) => {
      if (!mine(event)) {
        return;
      }
      send({ kind: PinDragEventKind.Cancel });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        send({ kind: PinDragEventKind.Cancel });
      }
    };
    const blur = () => send({ kind: PinDragEventKind.Blur });
    const scroll = () => hover(pointer.current);
    window.addEventListener("dragstart", start);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", end);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    window.addEventListener("scroll", scroll, true);
    const previous = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", end);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
      window.removeEventListener("scroll", scroll, true);
      document.body.style.userSelect = previous;
    };
  }, [active, send, hover]);

  // A row list that changes during the gesture is stale: the dragged row going away cancels, otherwise the separator is read again.
  useEffect(() => {
    const held = dragRef.current;
    if (held.phase === PinDragPhase.Idle) {
      return;
    }
    if (!ids.includes(held.sourceId) && groupingRef.current?.canDrag(held.sourceId) !== true) {
      send({ kind: PinDragEventKind.Stale });
      return;
    }
    if (held.phase === PinDragPhase.Dragging) {
      hover(pointer.current);
    }
  }, [ids, send, hover]);

  const rowProps = useCallback((id: string): PinDragRowProps => ({
    draggable: false,
    onDragStart: (event) => event.preventDefault(),
    onPointerDown: (event) => {
      if (event.button !== 0 || event.defaultPrevented || dragRef.current.phase !== PinDragPhase.Idle) {
        return;
      }
      if (groupingRef.current?.canDrag(id) !== true && (idsRef.current.length < 2 || !idsRef.current.includes(id))) {
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(OWN_CONTROLS) !== null) {
        return;
      }
      const trigger = event.currentTarget;
      const row = trigger.closest<HTMLElement>(`[${PIN_ROW_ATTR}]`) ?? trigger;
      const container = row.closest<HTMLElement>(`[${PIN_LIST_ATTR}]`);
      if (container === null) {
        return;
      }
      const box = row.getBoundingClientRect();
      root.current = container;
      pointerId.current = event.pointerId ?? 0;
      pointer.current = { x: event.clientX, y: event.clientY };
      source.current = { title: titleRef.current(id), width: box.width, offsetX: event.clientX - box.left, offsetY: event.clientY - box.top };
      send({ kind: PinDragEventKind.Press, sourceId: id, pointer: pointer.current });
    },
  }), [send]);

  let overlay: ReactNode = null;
  if (drag.phase === PinDragPhase.Dragging) {
    const container = root.current;
    const line = container !== null && (drag.drop?.edge === "before" || drag.drop?.edge === "after") ? pinDropLine(container, drag.drop) : null;
    const { title, width, offsetX, offsetY } = source.current;
    overlay = createPortal(
      <>
        {line === null || drag.drop === null ? null : (
          <div
            data-slot="session-pin-drop-line"
            data-edge={drag.drop.edge}
            data-target={drag.drop.targetId}
            aria-hidden="true"
            className="pointer-events-none fixed z-[62] rounded-full bg-primary"
            style={{ left: line.left, top: line.top, width: line.width, height: line.height }}
          />
        )}
        {drag.input === "pointer" && <div
          data-slot="session-pin-drag-preview"
          aria-hidden="true"
          className="pointer-events-none fixed left-0 top-0 z-[61] opacity-90 flex h-(--chrome-control-height) min-w-0 items-center gap-1.5 rounded-md border bg-popover px-2 text-sm text-popover-foreground shadow-md"
          style={{ width, transform: `translate3d(${drag.pointer.x - offsetX}px, ${drag.pointer.y - offsetY}px, 0)` }}
        >
          {idsRef.current.includes(drag.sourceId) ? <PinIcon aria-hidden="true" className="size-3.5 shrink-0" /> : <FolderInputIcon aria-hidden="true" className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{title}</span>
        </div>}
      </>,
      document.body,
    );
  }

  return {
    draggingId: drag.phase === PinDragPhase.Dragging ? drag.sourceId : null,
    rowProps,
    overId: drag.phase === PinDragPhase.Dragging && drag.drop?.edge === "into" ? drag.drop.targetId : null,
    overlay,
  };
}
