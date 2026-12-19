import { expect, test } from "bun:test";
import { OrderPhase, OrderEvent, accountOrder, reconcileAccountOrder, type AccountOrder } from "@agent-harness/app/features/cost/AccountOrder";

const initial: AccountOrder = { kind: OrderPhase.Idle, order: ["a", "b", "c"] };
test.each([null, "invalid", {}, ["b", "b", "removed", 42]])("reconciles saved order %j", value => {
  expect(reconcileAccountOrder(value, ["a", "b", "c"])).toEqual(Array.isArray(value) ? ["b", "a", "c"] : initial.order);
});
test.each([OrderEvent.Drop, OrderEvent.Cancel])("drag previews and %s settles correctly", kind => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  const moved = accountOrder(started, { kind: OrderEvent.Over, id: "c", pointerId: 1 });
  expect(moved.order).toEqual(["b", "c", "a"]);
  expect(accountOrder(moved, { kind, pointerId: 1 })).toEqual({ kind: OrderPhase.Idle, order: kind === OrderEvent.Drop ? moved.order : initial.order });
});
test.each([OrderEvent.Over, OrderEvent.Drop, OrderEvent.Cancel])("stale pointer cannot %s", kind => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  expect(accountOrder(started, { kind, id: "c", pointerId: 2 })).toBe(started);
});
test("refresh removing the dragged account cancels and appends new accounts", () => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "b", pointerId: 1 });
  expect(accountOrder(started, { kind: OrderEvent.Reconcile, ids: ["c", "a", "new"] })).toEqual({ kind: OrderPhase.Idle, order: ["a", "c", "new"] });
});
test.each([-1, 0, 2, 99])("keyboard target %s is bounded", to => {
  expect(accountOrder(initial, { kind: OrderEvent.Move, id: "a", to }).order).toEqual(to <= 0 ? ["a", "b", "c"] : ["b", "c", "a"]);
});
