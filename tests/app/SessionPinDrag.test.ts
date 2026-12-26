import { describe, expect, test } from "bun:test";

import { PIN_DRAG_IDLE, PinDragEffectKind, PinDragEventKind, PinDragPhase, pinDragStep, pinDropAt, pinDropIsLive } from "@agent-harness/app/features/sidebar/SessionPinDrag";
import type { PinBox, PinDragEvent, PinDragState, PinDrop } from "@agent-harness/app/features/sidebar/SessionPinDrag";


const press: PinDragEvent = { kind: PinDragEventKind.Press, sourceId: "a", pointer: { x: 10, y: 10 } };
const pressed = pinDragStep(PIN_DRAG_IDLE, press).state;
const lifted = pinDragStep(pressed, { kind: PinDragEventKind.Move, pointer: { x: 30, y: 10 } }).state;
const move = (x: number, y: number): PinDragEvent => ({ kind: PinDragEventKind.Move, pointer: { x, y } });
const hover = (drop: PinDrop | null): PinDragEvent => ({ kind: PinDragEventKind.Hover, drop });
const drop: PinDrop = { sourceId: "a", targetId: "c", edge: "before" };
const over = pinDragStep(lifted, hover(drop)).state;

type Row = [name: string, from: PinDragState, event: PinDragEvent, phase: PinDragPhase, target: string | null, effect: string];
const rows: Row[] = [
  ["press on an idle list", PIN_DRAG_IDLE, press, PinDragPhase.Pressed, null, "none"],
  ["a second press while pressed is a duplicate", pressed, { ...press, sourceId: "b" }, PinDragPhase.Pressed, null, "none"],
  ["a small move stays a press (it is a click)", pressed, move(12, 11), PinDragPhase.Pressed, null, "none"],
  ["a move past the threshold lifts the row without a drop yet", pressed, move(30, 10), PinDragPhase.Dragging, null, "none"],
  ["a hover names the insertion separator", lifted, hover(drop), PinDragPhase.Dragging, "c", "none"],
  ["a hover outside the list clears the drop", over, hover(null), PinDragPhase.Dragging, null, "none"],
  ["the same hover twice changes nothing", over, hover({ ...drop }), PinDragPhase.Dragging, "c", "none"],
  ["a release over a separator moves", over, { kind: PinDragEventKind.Release }, PinDragPhase.Idle, null, "move"],
  ["a release without a separator cancels", lifted, { kind: PinDragEventKind.Release }, PinDragPhase.Idle, null, "cancel"],
  ["a release while only pressed is a click", pressed, { kind: PinDragEventKind.Release }, PinDragPhase.Idle, null, "none"],
  ["Escape while dragging cancels", over, { kind: PinDragEventKind.Cancel }, PinDragPhase.Idle, null, "cancel"],
  ["a blur while dragging cancels", over, { kind: PinDragEventKind.Blur }, PinDragPhase.Idle, null, "cancel"],
  ["a row list that changed under the drag cancels", over, { kind: PinDragEventKind.Stale }, PinDragPhase.Idle, null, "cancel"],
  ["Escape while only pressed ends the press with no effect", pressed, { kind: PinDragEventKind.Cancel }, PinDragPhase.Idle, null, "none"],
  ["stale while only pressed ends the press with no effect", pressed, { kind: PinDragEventKind.Stale }, PinDragPhase.Idle, null, "none"],
  ["a stale move on an idle list is ignored", PIN_DRAG_IDLE, move(50, 50), PinDragPhase.Idle, null, "none"],
  ["a stale hover on an idle list is ignored", PIN_DRAG_IDLE, hover(drop), PinDragPhase.Idle, null, "none"],
  ["a stale release on an idle list is ignored", PIN_DRAG_IDLE, { kind: PinDragEventKind.Release }, PinDragPhase.Idle, null, "none"],
  ["a press while dragging is a duplicate", over, press, PinDragPhase.Dragging, "c", "none"],
];

describe("pin drag machine", () => {
  test.each(rows)("%s", (_name, from, event, phase, target, effect) => {
    const step = pinDragStep(from, event);
    expect(step.state.phase).toBe(phase);
    expect(step.effect.kind).toBe(effect as never);
    if (step.state.phase === PinDragPhase.Dragging) {
      expect(step.state.drop?.targetId ?? null).toBe(target);
    }
  });

  test("a move effect names the source, the target and the edge", () => {
    expect(pinDragStep(over, { kind: PinDragEventKind.Release }).effect).toEqual({ kind: PinDragEffectKind.Move, drop });
  });

  test("the pointer follows while dragging", () => {
    const step = pinDragStep(lifted, move(99, 77)).state;
    expect(step.phase === PinDragPhase.Dragging && step.pointer).toEqual({ x: 99, y: 77 });
  });
});

const boxes: readonly PinBox[] = [
  { id: "a", left: 10, right: 210, top: 0, bottom: 40 },
  { id: "b", left: 10, right: 210, top: 48, bottom: 88 },
  { id: "c", left: 10, right: 210, top: 96, bottom: 136 },
];

describe("pin drop separator", () => {
  test.each([
    ["above the first row is outside the list", "b", { x: 100, y: -1 }, null],
    ["below the last row is outside the list", "b", { x: 100, y: 137 }, null],
    ["left of the rows is outside the list", "b", { x: 9, y: 70 }, null],
    ["right of the rows is outside the list", "b", { x: 211, y: 70 }, null],
    ["top half of a row above the source is before it", "c", { x: 100, y: 10 }, { sourceId: "c", targetId: "a", edge: "before" }],
    ["bottom half of one row and top half of the next share a separator", "c", { x: 100, y: 44 }, { sourceId: "c", targetId: "b", edge: "before" }],
    ["a separator above the source moves it up", "c", { x: 100, y: 50 }, { sourceId: "c", targetId: "b", edge: "before" }],
    ["a separator below the source moves it down", "a", { x: 100, y: 90 }, { sourceId: "a", targetId: "c", edge: "before" }],
    ["below the last row moves after it", "a", { x: 100, y: 130 }, { sourceId: "a", targetId: "c", edge: "after" }],
    ["the source's own top half is no target", "a", { x: 100, y: 10 }, null],
    ["the separator just after the source is no target", "a", { x: 100, y: 44 }, null],
    ["the source's own bottom half is no target", "a", { x: 100, y: 30 }, null],
    ["the last row below itself is no target", "c", { x: 100, y: 130 }, null],
  ])("%s", (_name, sourceId, pointer, expected) => {
    expect(pinDropAt(boxes, pointer as { x: number; y: number }, sourceId as string)).toEqual(expected as PinDrop | null);
  });

  test("a source that is no longer rendered has no drop", () => {
    expect(pinDropAt(boxes, { x: 100, y: 130 }, "gone")).toBeNull();
    expect(pinDropAt([], { x: 100, y: 10 }, "a")).toBeNull();
  });

  test.each([
    ["a live move down", ["a", "b", "c"], { sourceId: "a", targetId: "c", edge: "before" }, true],
    ["a live move up", ["a", "b", "c"], { sourceId: "c", targetId: "a", edge: "before" }, true],
    ["a live move to the end", ["a", "b", "c"], { sourceId: "a", targetId: "c", edge: "after" }, true],
    ["before the next row leaves the order", ["a", "b", "c"], { sourceId: "a", targetId: "b", edge: "before" }, false],
    ["after the previous row leaves the order", ["a", "b", "c"], { sourceId: "b", targetId: "a", edge: "after" }, false],
    ["the same row is no move", ["a", "b", "c"], { sourceId: "a", targetId: "a", edge: "after" }, false],
    ["a vanished source is stale", ["b", "c"], { sourceId: "a", targetId: "c", edge: "before" }, false],
    ["a vanished target is stale", ["a", "b"], { sourceId: "a", targetId: "c", edge: "before" }, false],
  ])("liveness: %s", (_name, ids, candidate, live) => {
    expect(pinDropIsLive(ids as string[], candidate as PinDrop)).toBe(live);
  });
});
