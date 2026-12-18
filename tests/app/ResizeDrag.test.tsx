import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { useRef } from "react";

import { isResizeHolding, resetResizeHoldForTests } from "@agent-harness/app/lib/ResizeHold";
import { IDLE_DRAG, SETTLING_DRAG, ResizeDragEventKind as Kind, ResizeDragPhase as Phase, reduceResizeDrag, useResizeDrag } from "@agent-harness/app/lib/useResizeDrag";
import type { ResizeDragEvent, ResizeDragState } from "@agent-harness/app/lib/useResizeDrag";

import { Sidebar, SidebarProvider, SidebarRail } from "@agent-harness/app/components/ui/sidebar";
import { DRAG_OVERLAY_SLOT } from "@agent-harness/app/lib/useResizeDrag";

import { cleanup, fireEvent, render, releaseDom } from "./Dom";

afterAll(() => releaseDom());
afterEach(() => {
  cleanup();
  document.body.removeAttribute("data-resizing");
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
    ["dragging + finish of the same pointer settles", dragging, { kind: Kind.Finish, pointerId: 1 }, SETTLING_DRAG],
    ["dragging ignores a finish of another pointer", dragging, { kind: Kind.Finish, pointerId: 2 }, dragging],
    ["dragging + abandon without a pointer (blur, hidden, unmount) settles", dragging, { kind: Kind.Abandon }, SETTLING_DRAG],
    ["dragging + cancel of the same pointer settles", dragging, { kind: Kind.Abandon, pointerId: 1 }, SETTLING_DRAG],
    ["dragging ignores a cancel of another pointer", dragging, { kind: Kind.Abandon, pointerId: 2 }, dragging],
    ["dragging ignores a second start", dragging, { kind: Kind.Start, pointerId: 2 }, dragging],
    ["dragging ignores settled", dragging, { kind: Kind.Settled }, dragging],
    ["idle ignores settled", IDLE_DRAG, { kind: Kind.Settled }, IDLE_DRAG],
    ["settling + settled is idle", SETTLING_DRAG, { kind: Kind.Settled }, IDLE_DRAG],
    ["settling + start drags again", SETTLING_DRAG, { kind: Kind.Start, pointerId: 3 }, { phase: Phase.Dragging, pointerId: 3 }],
    ["settling ignores a move", SETTLING_DRAG, { kind: Kind.Move, pointerId: 1 }, SETTLING_DRAG],
    ["settling ignores a finish", SETTLING_DRAG, { kind: Kind.Finish, pointerId: 1 }, SETTLING_DRAG],
    ["settling ignores an abandon", SETTLING_DRAG, { kind: Kind.Abandon }, SETTLING_DRAG],
  ])("%s", (_name, state, event, expected) => {
    expect(reduceResizeDrag(state, event)).toEqual(expected);
  });
});

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

function Probe({ log, press = true }: { log: string[]; press?: boolean }) {
  const ref = useRef(null);
  const handlers = useResizeDrag(() => (press ? { mark: document.body, resize: (x) => void log.push(`resize ${x}`), finish: (x) => void log.push(`finish ${x}`), cancel: () => void log.push("cancel") } : null));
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
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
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

  test("data-resizing is on from the press, no easing; it goes one frame after the end, never before", async () => {
    render(<Probe log={[]} />);
    press();
    expect(document.body.hasAttribute("data-resizing")).toBe(true);
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 1 });
    expect(document.body.hasAttribute("data-resizing")).toBe(true); // settling
    await nextFrame();
    await nextFrame();
    expect(document.body.hasAttribute("data-resizing")).toBe(false);
  });

  test("a press while settling marks again and the old removal does not strip the new drag", async () => {
    render(<Probe log={[]} />);
    press();
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 1 });
    press();
    await nextFrame();
    await nextFrame();
    expect(document.body.hasAttribute("data-resizing")).toBe(true);
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 1 });
  });

  test.each([
    ["pointer cancel", () => fireEvent.pointerCancel(handle(), { pointerId: 1 })],
    ["lost capture", () => fireEvent.lostPointerCapture(handle(), { pointerId: 1 })],
  ])("%s leaves no data-resizing", async (_name, end) => {
    render(<Probe log={[]} />);
    press();
    end();
    await nextFrame();
    await nextFrame();
    expect(document.body.hasAttribute("data-resizing")).toBe(false);
  });

  test("unmounting mid-drag leaves no data-resizing", () => {
    const view = render(<Probe log={[]} />);
    press();
    view.unmount();
    expect(document.body.hasAttribute("data-resizing")).toBe(false);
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

// The pointer shield: a transparent full-viewport layer, there only while the phase is dragging.
const shield = (): HTMLElement | null => document.querySelector<HTMLElement>(`[data-slot=${DRAG_OVERLAY_SLOT}]`);
const ENDS: ReadonlyArray<readonly [string, (target: HTMLElement) => void]> = [
  ["release", (target) => fireEvent.pointerUp(target, { pointerId: 1, clientX: 5 })],
  ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
  ["pointer cancel", (target) => fireEvent.pointerCancel(target, { pointerId: 1 })],
  ["lost capture", (target) => fireEvent.lostPointerCapture(target, { pointerId: 1 })],
];

describe("the pointer shield", () => {
  test("absent before the press; present, fixed, topmost and transparent while dragging", () => {
    render(<Probe log={[]} />);
    expect(shield()).toBeNull();
    press();
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 4 });
    const style = shield()!.style;
    expect([style.position, style.zIndex, style.cursor, style.userSelect]).toEqual(["fixed", "2147483647", "col-resize", "none"]);
  });

  test.each(ENDS)("%s removes the shield, the body cursor and the body selection lock", (_name, end) => {
    render(<Probe log={[]} />);
    press();
    end(handle());
    expect([shield(), document.body.style.cursor, document.body.style.userSelect]).toEqual([null, "", ""]);
  });

  test("unmount removes the shield", () => {
    const view = render(<Probe log={[]} />);
    press();
    view.unmount();
    expect(shield()).toBeNull();
  });
});

// The left sidebar: the drag writes inline widths on the gap and the container only, never the variable on the wrapper.
describe("the left sidebar rail", () => {
  const box = (slot: string): HTMLElement => document.querySelector<HTMLElement>(`[data-slot=${slot}]`)!;
  const wrapper = (): HTMLElement => box("sidebar-wrapper");
  const rail = (): HTMLElement => box("sidebar-rail");
  const inline = (): string[] => [box("sidebar-gap").style.width, box("sidebar-container").style.width];
  const mount = () => render(<SidebarProvider><Sidebar><SidebarRail /></Sidebar></SidebarProvider>);

  test("a move writes inline widths on the two boxes and no variable on the wrapper", async () => {
    mount();
    const before = wrapper().style.getPropertyValue("--sidebar-width");
    fireEvent.pointerDown(rail(), { button: 0, pointerId: 1, clientX: 256 });
    fireEvent.pointerMove(rail(), { pointerId: 1, clientX: 300 });
    await nextFrame();
    expect(inline()).toEqual(["300px", "300px"]);
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe(before);
    expect(shield()).not.toBeNull();
  });

  test.each(ENDS)("%s leaves no inline width, no data-resizing and no shield", async (_name, end) => {
    mount();
    fireEvent.pointerDown(rail(), { button: 0, pointerId: 1, clientX: 256 });
    fireEvent.pointerMove(rail(), { pointerId: 1, clientX: 300 });
    await nextFrame();
    end(rail());
    await nextFrame();
    await nextFrame();
    expect(inline()).toEqual(["", ""]);
    expect([wrapper().hasAttribute("data-resizing"), shield()]).toEqual([false, null]);
  });
});
