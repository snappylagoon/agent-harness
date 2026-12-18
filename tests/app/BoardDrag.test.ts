import { describe, expect, test } from "bun:test";

import type { BoardColumn, BoardIssue } from "@agent-harness/app/features/board/Board";
import { DRAG_IDLE, DragEffectKind, DragEventKind, DragPhase, applyMove, dragStep, edgeSpeed, positionPlan, slotIndexAt } from "@agent-harness/app/features/board/BoardDrag";
import type { DragEvent, DragState } from "@agent-harness/app/features/board/BoardDrag";

// The drag state machine, as a table: each row is a start state, an event, the phase and slot after it, and the effect.

const press: DragEvent = { kind: DragEventKind.Press, cardId: "a", from: "open", fromIndex: 1, allowed: ["open", "in_progress"], pointer: { x: 10, y: 10 }, offset: { x: 3, y: 4 } };
const pressed = dragStep(DRAG_IDLE, press).state;
const lifted = dragStep(pressed, { kind: DragEventKind.Move, pointer: { x: 30, y: 10 } }).state;
const over = (column: BoardColumn | null, index: number): DragState => dragStep(lifted, { kind: DragEventKind.Hover, column, index }).state;
const hover = (column: BoardColumn | null, index: number): DragEvent => ({ kind: DragEventKind.Hover, column, index });
const move = (x: number, y: number): DragEvent => ({ kind: DragEventKind.Move, pointer: { x, y } });

type Row = [name: string, from: DragState, event: DragEvent, phase: DragPhase, slot: [BoardColumn | null, number] | null, effect: string];
const rows: Row[] = [
  ["press on an idle board", DRAG_IDLE, press, DragPhase.Pressed, null, "none"],
  ["a second press while pressed is a duplicate", pressed, { ...press, cardId: "b" }, DragPhase.Pressed, null, "none"],
  ["a small move stays a press (it is a click)", pressed, move(12, 11), DragPhase.Pressed, null, "none"],
  ["a move past the threshold lifts the card where it was", pressed, move(30, 10), DragPhase.Dragging, ["open", 1], "none"],
  ["a move over another column opens the slot there", lifted, hover("in_progress", 2), DragPhase.Dragging, ["in_progress", 2], "none"],
  ["a move in the same column changes the index", over("open", 3), hover("open", 0), DragPhase.Dragging, ["open", 0], "none"],
  ["a column the card may not go to gives no slot", lifted, hover("closed", 1), DragPhase.Dragging, [null, 0], "none"],
  ["outside every column gives no slot", lifted, hover(null, 5), DragPhase.Dragging, [null, 0], "none"],
  ["the same hover twice changes nothing", over("in_progress", 2), hover("in_progress", 2), DragPhase.Dragging, ["in_progress", 2], "none"],
  ["a drop on another column moves", over("in_progress", 2), { kind: DragEventKind.Release }, DragPhase.Idle, null, "move"],
  ["a drop at another place of the same column moves", over("open", 0), { kind: DragEventKind.Release }, DragPhase.Idle, null, "move"],
  ["a drop at the place it came from cancels", lifted, { kind: DragEventKind.Release }, DragPhase.Idle, null, "cancel"],
  ["a drop outside a column cancels", over(null, 0), { kind: DragEventKind.Release }, DragPhase.Idle, null, "cancel"],
  ["a drop on a column that is not allowed cancels", over("closed", 0), { kind: DragEventKind.Release }, DragPhase.Idle, null, "cancel"],
  ["Escape while dragging cancels", over("in_progress", 2), { kind: DragEventKind.Cancel }, DragPhase.Idle, null, "cancel"],
  ["a blur while dragging cancels", over("in_progress", 2), { kind: DragEventKind.Blur }, DragPhase.Idle, null, "cancel"],
  ["Escape while only pressed ends the press with no effect", pressed, { kind: DragEventKind.Cancel }, DragPhase.Idle, null, "none"],
  ["a release while only pressed is a click", pressed, { kind: DragEventKind.Release }, DragPhase.Idle, null, "none"],
  ["a stale move on an idle board is ignored", DRAG_IDLE, move(50, 50), DragPhase.Idle, null, "none"],
  ["a stale hover on an idle board is ignored", DRAG_IDLE, hover("open", 1), DragPhase.Idle, null, "none"],
  ["a stale release on an idle board is ignored", DRAG_IDLE, { kind: DragEventKind.Release }, DragPhase.Idle, null, "none"],
  ["a second Escape after the drag ended is ignored", DRAG_IDLE, { kind: DragEventKind.Cancel }, DragPhase.Idle, null, "none"],
  ["a press while dragging is a duplicate", lifted, press, DragPhase.Dragging, ["open", 1], "none"],
];

describe("board drag machine", () => {
  test.each(rows)("%s", (_name, from, event, phase, slot, effect) => {
    const step = dragStep(from, event);
    expect(step.state.phase).toBe(phase);
    expect(step.effect.kind).toBe(effect as never);
    if (slot !== null && step.state.phase === DragPhase.Dragging) {
      expect([step.state.overColumn, step.state.overIndex]).toEqual(slot);
    }
  });

  test("a move effect names the card, the column and the place", () => {
    expect(dragStep(over("in_progress", 2), { kind: DragEventKind.Release }).effect).toEqual({ kind: DragEffectKind.Move, cardId: "a", to: "in_progress", index: 2 });
  });

  test("the pointer follows while dragging", () => {
    const step = dragStep(lifted, move(99, 77)).state;
    expect(step.phase === DragPhase.Dragging && step.pointer).toEqual({ x: 99, y: 77 });
  });
});

describe("board drag slots", () => {
  test.each([
    [[10, 30, 50], 5, 0],
    [[10, 30, 50], 31, 2],
    [[10, 30, 50], 99, 3],
    [[], 12, 0],
  ])("middles %p, pointer %p gives place %p", (middles, y, index) => {
    expect(slotIndexAt(middles, y)).toBe(index);
  });

  test.each([
    ["an empty column", [], 0, 0, 0],
    ["the end", [1, 2], 2, 3, 0],
    ["the start", [1, 2], 0, 0, 0],
    ["between two", [1, 3], 1, 2, 0],
    ["between equal positions renumbers the column", [0, 0, 0], 1, 1024, 2],
  ])("positions: %s", (_name, positions, index, position, shifts) => {
    const plan = positionPlan(positions, index);
    expect(plan.position).toBe(position);
    expect(plan.shifts).toHaveLength(shifts);
  });

  test("a renumbered column keeps the order around the new place", () => {
    const plan = positionPlan([0, 0, 0], 1);
    expect(plan.shifts).toEqual([{ at: 1, position: 2048 }, { at: 2, position: 3072 }]);
  });

  test("applyMove takes the card out and puts it at the place", () => {
    const issue = (id: string, state: BoardColumn): BoardIssue => ({ id, state }) as BoardIssue;
    const groups = { open: [issue("a", "open"), issue("b", "open")], in_progress: [issue("c", "in_progress")], in_review: [], closed: [] };
    const next = applyMove(groups, "a", "in_progress", 0);
    expect(next.open.map((one) => one.id)).toEqual(["b"]);
    expect(next.in_progress.map((one) => `${one.id}:${one.state}`)).toEqual(["a:in_progress", "c:in_progress"]);
  });

  test.each([
    ["the middle", 300, 0],
    ["inside the near edge zone", 28, -18 * (36 / 64)],
    ["at the low edge", 0, -18],
    ["beyond the low edge", -50, -18],
    ["at the high edge", 600, 18],
    ["beyond the high edge", 900, 18],
  ])("edgeSpeed in a 0 to 600 strip: %s", (_name, pos, speed) => {
    expect(edgeSpeed(pos as number, 0, 600)).toBeCloseTo(speed as number, 5);
  });
  test("edgeSpeed of a strip too small for two zones never exceeds the max", () => {
    expect(Math.abs(edgeSpeed(10, 0, 40))).toBeLessThanOrEqual(18);
    expect(edgeSpeed(5, 0, 0)).toBe(0);
  });
});
