import { assertNever } from "@agent-harness/client-sdk";

export const ACCOUNT_ORDER_KEY = "usage.account-order";
export const OrderPhase = { Idle: "idle", Dragging: "dragging" } as const;
export const OrderEvent = { Start: "start", Over: "over", Drop: "drop", Cancel: "cancel", Move: "move", Reconcile: "reconcile" } as const;
export type AccountOrder =
  | { kind: typeof OrderPhase.Idle; order: string[] }
  | { kind: typeof OrderPhase.Dragging; order: string[]; id: string; pointerId: number; target: AccountDrop | null };
export type AccountOrderEvent =
  | { kind: typeof OrderEvent.Start; id: string; pointerId: number }
  | { kind: typeof OrderEvent.Over; target: AccountDrop | null; pointerId: number }
  | { kind: typeof OrderEvent.Drop; pointerId: number }
  | { kind: typeof OrderEvent.Cancel; pointerId: number | null }
  | { kind: typeof OrderEvent.Move; id: string; to: number }
  | { kind: typeof OrderEvent.Reconcile; ids: string[] };

export function reconcileAccountOrder(value: unknown, ids: readonly string[]): string[] {
  const saved = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && ids.includes(id)) : [];
  return [...new Set([...saved, ...ids])];
}
function move(order: string[], id: string, to: number): string[] {
  if (!order.includes(id)) return order;
  const result = order.filter(item => item !== id);
  result.splice(Math.max(0, Math.min(result.length, to)), 0, id);
  return result;
}
export function accountOrder(state: AccountOrder, event: AccountOrderEvent): AccountOrder {
  switch (event.kind) {
    case OrderEvent.Start: return state.kind !== OrderPhase.Idle || !state.order.includes(event.id) ? state : { kind: OrderPhase.Dragging, order: state.order, id: event.id, pointerId: event.pointerId, target: null };
    case OrderEvent.Over: {
      if (state.kind !== OrderPhase.Dragging || event.pointerId !== state.pointerId) return state;
      const target = event.target !== null && event.target.before !== null && (!state.order.includes(event.target.before) || event.target.before === state.id) ? null : event.target;
      return state.target?.before === target?.before ? state : { ...state, target };
    }
    case OrderEvent.Drop: return state.kind !== OrderPhase.Dragging || event.pointerId !== state.pointerId ? state : { kind: OrderPhase.Idle, order: state.target === null ? state.order : move(state.order, state.id, state.target.before === null ? state.order.length - 1 : state.order.filter(id => id !== state.id).indexOf(state.target.before)) };
    case OrderEvent.Cancel: return state.kind !== OrderPhase.Dragging || (event.pointerId !== null && event.pointerId !== state.pointerId) ? state : { kind: OrderPhase.Idle, order: state.order };
    case OrderEvent.Move: return state.kind !== OrderPhase.Idle ? state : { ...state, order: move(state.order, event.id, event.to) };
    case OrderEvent.Reconcile: {
      const order = reconcileAccountOrder(state.order, event.ids);
      if (state.kind === OrderPhase.Dragging) {
        const unchanged = order.length === state.order.length && order.every((id, index) => id === state.order[index]);
        return event.ids.includes(state.id) ? { ...state, order, target: unchanged ? state.target : null } : { kind: OrderPhase.Idle, order };
      }
      return { kind: OrderPhase.Idle, order };
    }
    default: return assertNever(event, "account order event");
  }
}

export type AccountDrop = { before: string | null };
export type AccountBox = { id: string; top: number; bottom: number };

/** Adjacent half-cards share one separator. Ignore both separators beside the source. */
export function accountDropAt(boxes: readonly AccountBox[], y: number, sourceId: string): AccountDrop | null {
  const from = boxes.findIndex(box => box.id === sourceId);
  if (from < 0 || boxes.length === 0 || y < boxes[0]!.top || y > boxes.at(-1)!.bottom) return null;
  const separator = boxes.filter(box => (box.top + box.bottom) / 2 < y).length;
  return separator === from || separator === from + 1 ? null : { before: boxes[separator]?.id ?? null };
}
