import { assertNever } from "@agent-harness/client-sdk";

export const ACCOUNT_ORDER_KEY = "usage.account-order";
export const OrderPhase = { Idle: "idle", Dragging: "dragging" } as const;
export const OrderEvent = { Start: "start", Over: "over", Drop: "drop", Cancel: "cancel", Move: "move", Reconcile: "reconcile" } as const;
export type AccountOrder =
  | { kind: typeof OrderPhase.Idle; order: string[] }
  | { kind: typeof OrderPhase.Dragging; order: string[]; before: string[]; id: string; pointerId: number };
export type AccountOrderEvent =
  | { kind: typeof OrderEvent.Start; id: string; pointerId: number }
  | { kind: typeof OrderEvent.Over; id: string; pointerId: number }
  | { kind: typeof OrderEvent.Drop; pointerId: number }
  | { kind: typeof OrderEvent.Cancel; pointerId: number | null }
  | { kind: typeof OrderEvent.Move; id: string; to: number }
  | { kind: typeof OrderEvent.Reconcile; ids: string[] };

/** Saved IDs are a preference, not the source of accounts: discard stale/duplicate IDs and append new accounts. */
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
/** Idle -> start -> dragging -> drop commits; cancel restores. Only the owning pointer can move/drop/cancel. */
export function accountOrder(state: AccountOrder, event: AccountOrderEvent): AccountOrder {
  switch (event.kind) {
    case OrderEvent.Start: return state.kind !== OrderPhase.Idle || !state.order.includes(event.id) ? state : { kind: OrderPhase.Dragging, order: state.order, before: state.order, id: event.id, pointerId: event.pointerId };
    case OrderEvent.Over: return state.kind !== OrderPhase.Dragging || event.pointerId !== state.pointerId || event.id === state.id || !state.order.includes(event.id) ? state : { ...state, order: move(state.order, state.id, state.order.indexOf(event.id)) };
    case OrderEvent.Drop: return state.kind !== OrderPhase.Dragging || event.pointerId !== state.pointerId ? state : { kind: OrderPhase.Idle, order: state.order };
    case OrderEvent.Cancel: return state.kind !== OrderPhase.Dragging || (event.pointerId !== null && event.pointerId !== state.pointerId) ? state : { kind: OrderPhase.Idle, order: state.before };
    case OrderEvent.Move: return state.kind !== OrderPhase.Idle ? state : { ...state, order: move(state.order, event.id, event.to) };
    case OrderEvent.Reconcile: {
      const order = reconcileAccountOrder(state.order, event.ids);
      if (state.kind === OrderPhase.Dragging) {
        const before = reconcileAccountOrder(state.before, event.ids);
        return event.ids.includes(state.id) ? { ...state, order, before } : { kind: OrderPhase.Idle, order: before };
      }
      return { kind: OrderPhase.Idle, order };
    }
    default: return assertNever(event, "account order event");
  }
}
