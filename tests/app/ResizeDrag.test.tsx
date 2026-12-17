import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { useRef } from "react";

import { isResizeHolding, resetResizeHoldForTests } from "@agent-harness/app/lib/ResizeHold";
import { IDLE_DRAG, ResizeDragEventKind as Kind, ResizeDragPhase as Phase, reduceResizeDrag, useResizeDrag } from "@agent-harness/app/lib/useResizeDrag";
import type { ResizeDragEvent, ResizeDragState } from "@agent-harness/app/lib/useResizeDrag";

import { cleanup, fireEvent, render, releaseDom } from "./Dom";

afterAll(() => releaseDom());
afterEach(() => {
  cleanup();
  resetResizeHoldForTests();
});

const dragging: ResizeDragState = { phase: Phase.Dragging, pointerId: 1 };

// The transition table: one row per (state, event) pair, stale ones included (they change nothing).
describe("the drag state machine", () => {
  test.each<[string, ResizeDragState, ResizeDragEvent, ResizeDragState]>([
    ["idle + start begins", IDLE_DRAG, { kind: Kind.Start, pointerId: 1 }, dragging],
    ["idle ignores a move", IDLE_DRAG, { kind: Kind.Move, pointerId: 1 }, IDLE_DRAG],
    ["idle ignores a finish", IDLE_DRAG, { kind: Kind.Finish, pointerId: 1 }, IDLE_DRAG],
    ["idle ignores an abandon", IDLE_DRAG, { kind: Kind.Abandon }, IDLE_DRAG],
    ["dragging + move stays", dragging, { kind: Kind.Move, pointerId: 1 }, dragging],
    ["dragging + finish of the same pointer ends", dragging, { kind: Kind.Finish, pointerId: 1 }, IDLE_DRAG],
    ["dragging ignores a finish of another pointer", dragging, { kind: Kind.Finish, pointerId: 2 }, dragging],
    ["dragging + abandon without a pointer (blur, hidden, unmount) ends", dragging, { kind: Kind.Abandon }, IDLE_DRAG],
    ["dragging + cancel of the same pointer ends", dragging, { kind: Kind.Abandon, pointerId: 1 }, IDLE_DRAG],
    ["dragging ignores a cancel of another pointer", dragging, { kind: Kind.Abandon, pointerId: 2 }, dragging],
    ["dragging ignores a second start", dragging, { kind: Kind.Start, pointerId: 2 }, dragging],
  ])("%s", (_name, state, event, expected) => {
    expect(reduceResizeDrag(state, event)).toEqual(expected);
  });
});

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

function Probe({ log, press = true }: { log: string[]; press?: boolean }) {
  const ref = useRef(null);
  const handlers = useResizeDrag(() => (press ? { resize: (x) => void log.push(`resize ${x}`), finish: (x) => void log.push(`finish ${x}`), cancel: () => void log.push("cancel") } : null));
  return <div ref={ref} data-testid="handle" {...handlers} />;
}

const handle = (): HTMLElement => document.querySelector<HTMLElement>("[data-testid=handle]")!;
const press = (): void => void fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientX: 0 });

describe("the drag hook", () => {
  test("moves in one frame make one resize with the latest x; the hold is on meanwhile", async () => {
    const log: string[] = [];
    render(<Probe log={log} />);
    press();
    expect(isResizeHolding()).toBe(true);
    for (const x of [5, 9, 14]) fireEvent.pointerMove(handle(), { pointerId: 1, clientX: x });
    expect(log).toEqual([]);
    await nextFrame();
    expect(log).toEqual(["resize 14"]);
  });

  test("release commits once at its x, drops the pending frame and ends the hold", async () => {
    const log: string[] = [];
    render(<Probe log={log} />);
    press();
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 5 });
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 20 });
    expect(log).toEqual(["finish 20"]);
    expect(isResizeHolding()).toBe(false);
    await nextFrame();
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 30 });
    expect(log).toEqual(["finish 20"]);
  });

  test.each([
    ["pointer cancel", () => fireEvent.pointerCancel(handle(), { pointerId: 1 })],
    ["lost capture", () => fireEvent.lostPointerCapture(handle(), { pointerId: 1 })],
    ["window blur", () => fireEvent.blur(window)],
    ["the tab hidden", () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      try { document.dispatchEvent(new Event("visibilitychange")); } finally { Reflect.deleteProperty(document, "visibilityState"); }
    }],
  ])("%s abandons the drag: cancel once, hold ended, no commit", (_name, end) => {
    const log: string[] = [];
    render(<Probe log={log} />);
    press();
    end();
    end();
    expect(log).toEqual(["cancel"]);
    expect(isResizeHolding()).toBe(false);
  });

  test("a lost capture after a release is stale", () => {
    const log: string[] = [];
    render(<Probe log={log} />);
    press();
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 3 });
    fireEvent.lostPointerCapture(handle(), { pointerId: 1 });
    expect(log).toEqual(["finish 3"]);
  });

  test("unmounting during a drag abandons it", () => {
    const log: string[] = [];
    const view = render(<Probe log={log} />);
    press();
    view.unmount();
    expect(log).toEqual(["cancel"]);
    expect(isResizeHolding()).toBe(false);
  });

  test("a press the session refuses starts nothing; a secondary button is ignored", () => {
    const log: string[] = [];
    render(<Probe log={log} press={false} />);
    press();
    expect(isResizeHolding()).toBe(false);
    cleanup();
    render(<Probe log={log} />);
    fireEvent.pointerDown(handle(), { button: 2, pointerId: 1 });
    expect(isResizeHolding()).toBe(false);
  });

  test("the body is not selectable or re-cursored after the drag", () => {
    render(<Probe log={[]} />);
    press();
    expect(document.body.style.getPropertyValue("user-select")).toBe("none");
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 1 });
    expect(document.body.style.getPropertyValue("user-select")).toBe("");
    expect(document.body.style.getPropertyValue("cursor")).toBe("");
  });
});
