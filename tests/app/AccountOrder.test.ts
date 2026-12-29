import { expect, test } from "bun:test";
import { OrderPhase, OrderEvent, accountDropAt, accountOrder, reconcileAccountOrder, type AccountOrder } from "@agent-harness/app/features/cost/AccountOrder";

const initial: AccountOrder = { kind: OrderPhase.Idle, order: ["a", "b", "c"] };
test.each([null, "invalid", {}, ["b", "b", "removed", 42]])("reconciles saved order %j", value => {
  expect(reconcileAccountOrder(value, ["a", "b", "c"])).toEqual(Array.isArray(value) ? ["b", "a", "c"] : initial.order);
});
test.each([OrderEvent.Drop, OrderEvent.Cancel])("drag keeps rows stationary until %s", kind => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  const moved = accountOrder(started, { kind: OrderEvent.Over, target: { before: null }, pointerId: 1 });
  expect(moved.order).toBe(initial.order);
  expect(accountOrder(moved, { kind: OrderEvent.Over, target: { before: null }, pointerId: 1 })).toBe(moved);
  expect(accountOrder(moved, { kind, pointerId: 1 })).toEqual({ kind: OrderPhase.Idle, order: kind === OrderEvent.Drop ? ["b", "c", "a"] : initial.order });
});
test.each([OrderEvent.Over, OrderEvent.Drop, OrderEvent.Cancel])("stale pointer cannot %s", kind => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  expect(accountOrder(started, { kind, target: { before: null }, pointerId: 2 })).toBe(started);
});
test.each([
  ["a", "c", ["b", "a", "c"]],
  ["c", "a", ["c", "a", "b"]],
  ["a", null, ["b", "c", "a"]],
] as const)("drop %s before %s", (id, before, order) => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id, pointerId: 1 });
  const over = accountOrder(started, { kind: OrderEvent.Over, target: { before }, pointerId: 1 });
  expect(accountOrder(over, { kind: OrderEvent.Drop, pointerId: 1 }).order).toEqual([...order]);
});
test("refresh removing the dragged account cancels and appends new accounts", () => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "b", pointerId: 1 });
  expect(accountOrder(started, { kind: OrderEvent.Reconcile, ids: ["c", "a", "new"] })).toEqual({ kind: OrderPhase.Idle, order: ["a", "c", "new"] });
});
test("refresh retaining accounts keeps the target; membership changes clear it", () => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  const over = accountOrder(started, { kind: OrderEvent.Over, target: { before: "c" }, pointerId: 1 });
  expect(accountOrder(over, { kind: OrderEvent.Reconcile, ids: initial.order })).toEqual(over);
  const removed = accountOrder(over, { kind: OrderEvent.Reconcile, ids: ["a", "b", "new"] });
  expect(accountOrder(removed, { kind: OrderEvent.Drop, pointerId: 1 }).order).toEqual(["a", "b", "new"]);
});
test("leaving the viewport clears the pending drop", () => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  const over = accountOrder(started, { kind: OrderEvent.Over, target: { before: null }, pointerId: 1 });
  const outside = accountOrder(over, { kind: OrderEvent.Over, target: null, pointerId: 1 });
  expect(accountOrder(outside, { kind: OrderEvent.Drop, pointerId: 1 }).order).toEqual(initial.order);
});
test.each([-1, 0, 2, 99])("keyboard target %s is bounded", to => {
  expect(accountOrder(initial, { kind: OrderEvent.Move, id: "a", to }).order).toEqual(to <= 0 ? ["a", "b", "c"] : ["b", "c", "a"]);
});
const boxes = [{ id: "a", top: 0, bottom: 200 }, { id: "b", top: 200, bottom: 260 }, { id: "c", top: 260, bottom: 360 }];
test.each([
  [-1, null], [100, null], [220, null], [231, { before: "c" }], [259, { before: "c" }],
  [261, { before: "c" }], [310, { before: "c" }], [311, { before: null }], [361, null],
] as const)("variable height insertion separator at y=%s", (y, expected) => {
  expect(accountDropAt(boxes, y, "a")).toEqual(expected);
});

test.each(["removed", "a"])("stale hover before %s cannot create an invalid drop", before => {
  const started = accountOrder(initial, { kind: OrderEvent.Start, id: "a", pointerId: 1 });
  const over = accountOrder(started, { kind: OrderEvent.Over, target: { before }, pointerId: 1 });
  expect(accountOrder(over, { kind: OrderEvent.Drop, pointerId: 1 }).order).toEqual(initial.order);
});
