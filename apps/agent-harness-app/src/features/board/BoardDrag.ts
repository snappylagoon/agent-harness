import type { BoardColumn, BoardIssue } from "./Board";

// The drag of a card as ONE state machine (no React). The view feeds it pointer events and acts on the effect it returns.
//
//   idle     --press------------------> pressed      (a press on a card; a plain click stays a click)
//   pressed  --move >= threshold-----> dragging     (the card is lifted; the slot starts where the card was)
//   pressed  --release/cancel/blur---> idle         (no effect: it was a click)
//   dragging --move------------------> dragging     (the lifted card follows the pointer)
//   dragging --hover(column, index)--> dragging     (the slot moves; a column the card may not go to gives no column)
//   dragging --release---------------> idle         (effect `move` when the slot changed the place, else `cancel`)
//   dragging --cancel (Esc) / blur---> idle         (effect `cancel`: the card goes back, nothing is sent)
//   any other event in any other phase is stale or a duplicate and changes nothing.

export const DRAG_THRESHOLD = 4;

export type Point = { readonly x: number; readonly y: number };

export const DragPhase = { Idle: "idle", Pressed: "pressed", Dragging: "dragging" } as const;
export type DragPhase = (typeof DragPhase)[keyof typeof DragPhase];

export type DragState =
  | { readonly phase: typeof DragPhase.Idle }
  | { readonly phase: typeof DragPhase.Pressed; readonly cardId: string; readonly from: BoardColumn; readonly fromIndex: number; readonly allowed: readonly BoardColumn[]; readonly origin: Point; readonly offset: Point }
  | {
      readonly phase: typeof DragPhase.Dragging;
      readonly cardId: string;
      readonly from: BoardColumn;
      readonly fromIndex: number;
      readonly allowed: readonly BoardColumn[];
      readonly pointer: Point;
      readonly offset: Point;
      /** The column the slot is in; null when the pointer is outside every column or over one the card may not go to. */
      readonly overColumn: BoardColumn | null;
      /** The place of the slot among the cards of that column, the dragged card not counted. */
      readonly overIndex: number;
    };

export const DRAG_IDLE: DragState = { phase: DragPhase.Idle };

export const DragEventKind = { Press: "press", Move: "move", Hover: "hover", Release: "release", Cancel: "cancel", Blur: "blur" } as const;

export type DragEvent =
  | { readonly kind: typeof DragEventKind.Press; readonly cardId: string; readonly from: BoardColumn; readonly fromIndex: number; readonly allowed: readonly BoardColumn[]; readonly pointer: Point; readonly offset: Point }
  | { readonly kind: typeof DragEventKind.Move; readonly pointer: Point }
  | { readonly kind: typeof DragEventKind.Hover; readonly column: BoardColumn | null; readonly index: number }
  | { readonly kind: typeof DragEventKind.Release }
  | { readonly kind: typeof DragEventKind.Cancel }
  | { readonly kind: typeof DragEventKind.Blur };

export const DragEffectKind = { None: "none", Move: "move", Cancel: "cancel" } as const;
export type DragEffect =
  | { readonly kind: typeof DragEffectKind.None }
  | { readonly kind: typeof DragEffectKind.Move; readonly cardId: string; readonly to: BoardColumn; readonly index: number }
  | { readonly kind: typeof DragEffectKind.Cancel; readonly cardId: string };

export type DragStep = { readonly state: DragState; readonly effect: DragEffect };

const NONE: DragEffect = { kind: DragEffectKind.None };
const stay = (state: DragState): DragStep => ({ state, effect: NONE });
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The one transition function. It never mutates; an event that changes nothing returns the same state object. */
export function dragStep(state: DragState, event: DragEvent): DragStep {
  switch (event.kind) {
    case DragEventKind.Press:
      return state.phase === DragPhase.Idle
        ? stay({ phase: DragPhase.Pressed, cardId: event.cardId, from: event.from, fromIndex: event.fromIndex, allowed: event.allowed, origin: event.pointer, offset: event.offset })
        : stay(state);
    case DragEventKind.Move:
      if (state.phase === DragPhase.Pressed) {
        return distance(state.origin, event.pointer) < DRAG_THRESHOLD
          ? stay(state)
          : stay({ phase: DragPhase.Dragging, cardId: state.cardId, from: state.from, fromIndex: state.fromIndex, allowed: state.allowed, pointer: event.pointer, offset: state.offset, overColumn: state.from, overIndex: state.fromIndex });
      }
      return state.phase === DragPhase.Dragging ? stay({ ...state, pointer: event.pointer }) : stay(state);
    case DragEventKind.Hover: {
      if (state.phase !== DragPhase.Dragging) {
        return stay(state);
      }
      const column = event.column !== null && state.allowed.includes(event.column) ? event.column : null;
      const index = column === null ? 0 : event.index;
      return column === state.overColumn && index === state.overIndex ? stay(state) : stay({ ...state, overColumn: column, overIndex: index });
    }
    case DragEventKind.Release:
      if (state.phase === DragPhase.Dragging) {
        const { overColumn, overIndex, from, fromIndex, cardId } = state;
                return { state: DRAG_IDLE, effect: overColumn === null || (overColumn === from && overIndex === fromIndex) ? { kind: DragEffectKind.Cancel, cardId } : { kind: DragEffectKind.Move, cardId, to: overColumn, index: overIndex } };
      }
      return state.phase === DragPhase.Pressed ? stay(DRAG_IDLE) : stay(state);
    case DragEventKind.Cancel:
    case DragEventKind.Blur:
      if (state.phase === DragPhase.Dragging) {
        return { state: DRAG_IDLE, effect: { kind: DragEffectKind.Cancel, cardId: state.cardId } };
      }
      return state.phase === DragPhase.Pressed ? stay(DRAG_IDLE) : stay(state);
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** The place among `middles` (the vertical middles of the cards in a column, top to bottom, the dragged card left out) a pointer at `y` falls in. */
export const slotIndexAt = (middles: readonly number[], y: number): number => middles.filter((middle) => middle < y).length;

/** Distance between two neighbours in a column that had to be renumbered. */
export const POSITION_STEP = 1024;

export type PositionPlan = { readonly position: number; /** Cards (by place in the column without the dragged one) that must change position too, only when the neighbours leave no gap. */ readonly shifts: readonly { readonly at: number; readonly position: number }[] };

/**
 * The `position` a card gets when it lands at `index` among the cards `positions` (sorted, the dragged card left out). Between two neighbours it is the middle;
 * at an end it is one step past; when the neighbours have the same position (the default 0 for every card) the column is renumbered and `shifts` says which cards move.
 */
export function positionPlan(positions: readonly number[], index: number): PositionPlan {
  const at = Math.max(0, Math.min(index, positions.length));
  const before = positions[at - 1];
  const after = positions[at];
  if (before === undefined && after === undefined) {
    return { position: 0, shifts: [] };
  }
  if (before === undefined) {
    return { position: (after as number) - 1, shifts: [] };
  }
  if (after === undefined) {
    return { position: before + 1, shifts: [] };
  }
  if (before < after) {
    return { position: (before + after) / 2, shifts: [] };
  }
  const shifts = positions.flatMap((old, place) => {
    const next = (place < at ? place : place + 1) * POSITION_STEP;
    return next === old ? [] : [{ at: place, position: next }];
  });
  return { position: at * POSITION_STEP, shifts };
}

/** The columns with `issueId` taken out of its column and put at `index` of `to` (what the board shows while the move is sent). */
export function applyMove(groups: Readonly<Record<BoardColumn, readonly BoardIssue[]>>, issueId: string, to: BoardColumn, index: number): Record<BoardColumn, BoardIssue[]> {
  const moved = Object.values(groups).flat().find((issue) => issue.id === issueId);
  const next = { open: [], in_progress: [], in_review: [], closed: [] } as Record<BoardColumn, BoardIssue[]>;
  for (const column of Object.keys(next) as BoardColumn[]) {
    next[column] = groups[column].filter((issue) => issue.id !== issueId);
  }
  if (moved !== undefined) {
    next[to].splice(Math.max(0, Math.min(index, next[to].length)), 0, { ...moved, state: to });
  }
  return next;
}

export const EDGE_ZONE_PX = 64;
export const EDGE_MAX_SPEED_PX = 18;

/** Pixels to scroll per frame for a pointer at `pos` in a strip from `low` to `high`: 0 in the middle, more the nearer the edge (full speed at the edge and beyond), negative toward `low`. */
export function edgeSpeed(pos: number, low: number, high: number): number {
  const zone = Math.min(EDGE_ZONE_PX, (high - low) / 2);
  if (zone <= 0) {
    return 0;
  }
  if (pos < low + zone) {
    return -EDGE_MAX_SPEED_PX * Math.min(1, (low + zone - pos) / zone);
  }
  if (pos > high - zone) {
    return EDGE_MAX_SPEED_PX * Math.min(1, (pos - (high - zone)) / zone);
  }
  return 0;
}
