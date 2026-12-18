import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { CenterFreezeEvent as Ev, CenterFreezePhase as Phase, createCenterFreeze, reduceCenterFreeze } from "@agent-harness/app/lib/CenterFreeze";
import { ResizeHoldKind, beginResizeHold, resetResizeHoldForTests } from "@agent-harness/app/lib/ResizeHold";
import { ProbeCounter, resizeProbe } from "@agent-harness/app/lib/ResizeProbe";
import { DRAG_OVERLAY_SLOT, useResizeDrag } from "@agent-harness/app/lib/useResizeDrag";

import { cleanup, fireEvent, render, releaseDom } from "./Dom";

afterAll(() => releaseDom());
afterEach(() => {
  cleanup();
  resetResizeHoldForTests();
  resizeProbe.disarm();
});

describe("the center freeze state machine", () => {
  test.each<[string, Phase, Ev, Phase]>([
    ["idle + hold begin", Phase.Idle, Ev.HoldBegin, Phase.Resizing],
    ["idle + center begin", Phase.Idle, Ev.CenterBegin, Phase.Frozen],
    ["idle ignores an end", Phase.Idle, Ev.HoldEnd, Phase.Idle],
    ["idle ignores a center end", Phase.Idle, Ev.CenterEnd, Phase.Idle],
    ["idle ignores a window resize", Phase.Idle, Ev.WindowResize, Phase.Idle],
    ["resizing + center begin", Phase.Resizing, Ev.CenterBegin, Phase.Frozen],
    ["resizing + hold end", Phase.Resizing, Ev.HoldEnd, Phase.Idle],
    ["resizing ignores a window resize", Phase.Resizing, Ev.WindowResize, Phase.Resizing],
    ["resizing ignores a duplicate begin", Phase.Resizing, Ev.HoldBegin, Phase.Resizing],
    ["frozen + center end", Phase.Frozen, Ev.CenterEnd, Phase.Resizing],
    ["frozen + hold end", Phase.Frozen, Ev.HoldEnd, Phase.Idle],
    ["frozen + window resize unfreezes", Phase.Frozen, Ev.WindowResize, Phase.Resizing],
    ["frozen ignores a second center begin", Phase.Frozen, Ev.CenterBegin, Phase.Frozen],
  ])("%s", (_name, state, event, expected) => {
    expect(reduceCenterFreeze(state, event)).toBe(expected);
  });
});

function Shell({ kind }: { kind: ResizeHoldKind }) {
  const handlers = useResizeDrag(() => ({ resize: () => undefined, finish: () => undefined, cancel: () => undefined }), { kind });
  return (
    <div>
      <div data-testid="handle" {...handlers} />
      <main data-slot="sidebar-inset">
        <div data-testid="child" />
      </main>
    </div>
  );
}

const q = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const frozenWidth = (): string => q("main").style.getPropertyValue("--center-frozen-width");
const isFrozen = (): boolean => q("main").hasAttribute("data-center-frozen");

function mount(kind: ResizeHoldKind, startWidth = 640) {
  render(<Shell kind={kind} />);
  let width = startWidth;
  q("main").getBoundingClientRect = () => ({ width }) as DOMRect; // happy-dom has no layout
  const freeze = createCenterFreeze();
  resizeProbe.arm();
  return { freeze, setWidth: (next: number) => void (width = next) };
}

const press = (): void => void fireEvent.pointerDown(q("[data-testid=handle]"), { button: 0, pointerId: 1, clientX: 100 });
const move = (x: number): void => void fireEvent.pointerMove(q("[data-testid=handle]"), { pointerId: 1, clientX: x });
const release = (x = 100): void => void fireEvent.pointerUp(q("[data-testid=handle]"), { pointerId: 1, clientX: x });

describe("a left or rail drag", () => {
  test("the frozen width is the start width, constant over the moves, released once at pointer up", () => {
    const { freeze, setWidth } = mount(ResizeHoldKind.Center);
    press();
    expect(isFrozen()).toBe(true);
    expect(frozenWidth()).toBe("640px");
    for (let x = 110; x <= 300; x += 10) {
      setWidth(640 - (x - 100)); // the center shrinks under the clip, the frozen width does not follow
      move(x);
      expect(frozenWidth()).toBe("640px");
    }
    expect(resizeProbe.disarm().counters).toEqual({ [ProbeCounter.CenterFreeze]: 1 });
    resizeProbe.arm();
    release(300);
    expect(isFrozen()).toBe(false);
    expect(frozenWidth()).toBe("");
    expect(q("main").hasAttribute("data-center-resizing")).toBe(false);
    expect(resizeProbe.disarm().counters).toEqual({ [ProbeCounter.CenterRelease]: 1 });
    expect(freeze.phase()).toBe(Phase.Idle);
    freeze.dispose();
  });

  test.each([
    ["pointer cancel", () => fireEvent.pointerCancel(q("[data-testid=handle]"), { pointerId: 1 })],
    ["lost capture", () => fireEvent.lostPointerCapture(q("[data-testid=handle]"), { pointerId: 1 })],
    ["a press and release without a move", () => release()],
  ])("%s releases the freeze once", (_name, end) => {
    const { freeze } = mount(ResizeHoldKind.Center);
    press();
    expect(isFrozen()).toBe(true);
    end();
    expect(isFrozen()).toBe(false);
    expect(resizeProbe.disarm().counters).toEqual({ [ProbeCounter.CenterFreeze]: 1, [ProbeCounter.CenterRelease]: 1 });
    freeze.dispose();
  });

  test("a window resize during the drag unfreezes once; the end does not release again", () => {
    const { freeze } = mount(ResizeHoldKind.Center);
    press();
    fireEvent(window, new Event("resize"));
    expect(isFrozen()).toBe(false);
    expect(freeze.phase()).toBe(Phase.Resizing);
    release();
    expect(resizeProbe.disarm().counters).toEqual({ [ProbeCounter.CenterFreeze]: 1, [ProbeCounter.CenterRelease]: 1 });
    freeze.dispose();
  });

  test("unmounting the freeze mid-drag puts the center back", () => {
    const { freeze } = mount(ResizeHoldKind.Center);
    press();
    freeze.dispose();
    expect(isFrozen()).toBe(false);
    expect(q("main").hasAttribute("data-center-resizing")).toBe(false);
    release();
  });
});

describe("other drags", () => {
  test("the right sidebar drag does not freeze: the center only gets the resizing flag", () => {
    const { freeze } = mount(ResizeHoldKind.Other);
    press();
    expect(isFrozen()).toBe(false);
    expect(q("main").hasAttribute("data-center-resizing")).toBe(true);
    release();
    expect(q("main").hasAttribute("data-center-resizing")).toBe(false);
    expect(resizeProbe.disarm().counters).toEqual({});
    freeze.dispose();
  });

  test("a center drag that starts during another hold freezes, and unfreezes while that hold goes on", () => {
    const { freeze } = mount(ResizeHoldKind.Center);
    const endOther = beginResizeHold();
    press();
    expect(isFrozen()).toBe(true);
    release();
    expect(isFrozen()).toBe(false);
    expect(q("main").hasAttribute("data-center-resizing")).toBe(true);
    endOther();
    expect(q("main").hasAttribute("data-center-resizing")).toBe(false);
    freeze.dispose();
  });
});

describe("the drag overlay", () => {
  test("a transparent full-viewport layer exists for the drag only", () => {
    const { freeze } = mount(ResizeHoldKind.Other);
    expect(document.querySelector(`[data-slot=${DRAG_OVERLAY_SLOT}]`)).toBeNull();
    press();
    const overlay = q(`[data-slot=${DRAG_OVERLAY_SLOT}]`);
    expect(overlay.style.position).toBe("fixed");
    expect(overlay.style.background).toBe("transparent");
    release();
    expect(document.querySelector(`[data-slot=${DRAG_OVERLAY_SLOT}]`)).toBeNull();
    freeze.dispose();
  });
});
