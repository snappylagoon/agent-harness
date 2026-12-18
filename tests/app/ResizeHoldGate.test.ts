import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { beginResizeHold, resetResizeHoldForTests } from "@agent-harness/app/lib/ResizeHold";
import { createHoldGate, HoldGateEvent, holdGateTransition, HoldGateKind, IDLE_GATE } from "@agent-harness/app/lib/ResizeHoldGate";
import type { HoldGateState } from "@agent-harness/app/lib/ResizeHoldGate";
import { followSize } from "@agent-harness/app/features/layout/SyncResize";

afterEach(resetResizeHoldForTests);

const holding = (dirty: boolean): HoldGateState => ({ kind: HoldGateKind.Holding, dirty });
const flushing: HoldGateState = { kind: HoldGateKind.Flushing };

describe("holdGateTransition", () => {
  const E = HoldGateEvent;
  const table: readonly [string, HoldGateState, HoldGateEvent, HoldGateState, boolean][] = [
    ["idle request runs", IDLE_GATE, E.Request, IDLE_GATE, true],
    ["idle begin holds", IDLE_GATE, E.Begin, holding(false), false],
    ["idle end is stale", IDLE_GATE, E.End, IDLE_GATE, false],
    ["idle flushed is stale", IDLE_GATE, E.Flushed, IDLE_GATE, false],
    ["holding request marks dirty", holding(false), E.Request, holding(true), false],
    ["holding dirty request stays dirty", holding(true), E.Request, holding(true), false],
    ["holding duplicate begin keeps dirty", holding(true), E.Begin, holding(true), false],
    ["holding clean end goes idle without work", holding(false), E.End, IDLE_GATE, false],
    ["holding dirty end flushes once", holding(true), E.End, flushing, true],
    ["holding flushed is stale", holding(true), E.Flushed, holding(true), false],
    ["flushing request is not lost", flushing, E.Request, flushing, true],
    ["flushing flushed goes idle", flushing, E.Flushed, IDLE_GATE, false],
    ["flushing duplicate end is stale", flushing, E.End, flushing, false],
    ["flushing begin holds again", flushing, E.Begin, holding(false), false],
  ];
  test.each(table)("%s", (_name, from, event, to, run) => {
    expect(holdGateTransition(from, event)).toEqual({ state: to, run });
  });
});

describe("createHoldGate", () => {
  test("outside a hold the work runs per request", () => {
    let runs = 0;
    const gate = createHoldGate(() => runs++);
    gate.request();
    gate.request();
    expect(runs).toBe(2);
  });

  test("requests during a hold run the work once at the end, and a clean hold runs nothing", () => {
    let runs = 0;
    const gate = createHoldGate(() => runs++);
    beginResizeHold()();
    expect(runs).toBe(0);
    const end = beginResizeHold();
    gate.request();
    gate.request();
    gate.request();
    expect(runs).toBe(0);
    end();
    end();
    expect(runs).toBe(1);
    expect(gate.state()).toEqual(IDLE_GATE);
  });

  test("the last state wins: the work reads the current value, no change is lost", () => {
    let layout = "a";
    const saved: string[] = [];
    const gate = createHoldGate(() => saved.push(layout));
    const end = beginResizeHold();
    for (const next of ["b", "c", "d"]) {
      layout = next;
      gate.request();
    }
    expect(saved).toEqual([]);
    end();
    expect(saved).toEqual(["d"]);
  });

  test("a gate made during a hold starts holding; a disposed gate ignores the end", () => {
    let runs = 0;
    const end = beginResizeHold();
    const gate = createHoldGate(() => runs++);
    gate.request();
    gate.dispose();
    end();
    expect(runs).toBe(0);
  });
});

describe("followSize", () => {
  type Box = { width: number; height: number };
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { raf: g["requestAnimationFrame"], caf: g["cancelAnimationFrame"], ro: g["ResizeObserver"] };
  let frames: Map<number, () => void>;
  let nextId: number;
  let notify: (...boxes: Box[]) => void;
  let layouts: number[][];

  beforeEach(() => {
    frames = new Map();
    nextId = 1;
    layouts = [];
    g["requestAnimationFrame"] = (fn: () => void) => {
      frames.set(nextId, fn);
      return nextId++;
    };
    g["cancelAnimationFrame"] = (id: number) => void frames.delete(id);
    g["ResizeObserver"] = class {
      constructor(cb: (entries: unknown[]) => void) {
        notify = (...boxes) => cb(boxes.map((contentRect) => ({ contentRect })));
      }
      observe(): void {}
      disconnect(): void {}
    };
  });
  afterEach(() => {
    g["requestAnimationFrame"] = saved.raf;
    g["cancelAnimationFrame"] = saved.caf;
    g["ResizeObserver"] = saved.ro;
  });

  const box = (width: number, height = 100): Box => ({ width, height });
  const start = (): (() => void) =>
    followSize({ clientWidth: 300, clientHeight: 100 } as HTMLElement, { layout: (w: number, h: number) => layouts.push([w, h]) } as never);
  /** Run the frame callbacks that are scheduled now (a callback may schedule the next one). */
  const tick = (): void => {
    const now = [...frames.values()];
    frames.clear();
    for (const fn of now) fn();
  };

  test("the initial size is laid out once", () => {
    start();
    expect(layouts).toEqual([[300, 100]]);
  });

  test("one callback with two entries lays out once, with the last size", () => {
    start();
    notify(box(310), box(320));
    expect(layouts).toEqual([[300, 100], [320, 100]]);
  });

  test("more callbacks in one frame: the first at once, one deferred layout with the latest size", () => {
    start();
    notify(box(310));
    notify(box(320));
    notify(box(330));
    expect(layouts).toEqual([[300, 100], [310, 100]]);
    tick();
    expect(layouts).toEqual([[300, 100], [310, 100], [330, 100]]);
    tick();
    tick();
    expect(layouts.length).toBe(3);
  });

  test("after the frame tick a new size is laid out at once", () => {
    start();
    notify(box(310));
    tick();
    notify(box(320));
    expect(layouts).toEqual([[300, 100], [310, 100], [320, 100]]);
  });

  test.each([
    ["an unchanged size", box(300)],
    ["a zero width", box(0)],
    ["a zero height", box(310, 0)],
  ])("%s gives no layout", (_name, size) => {
    start();
    notify(size);
    tick();
    expect(layouts).toEqual([[300, 100]]);
  });

  test("the dock is laid out live during a resize hold", () => {
    start();
    const end = beginResizeHold();
    notify(box(310));
    tick();
    notify(box(320));
    expect(layouts).toEqual([[300, 100], [310, 100], [320, 100]]);
    end();
  });

  test("the disposer cancels the pending frame: no layout after stop()", () => {
    const stop = start();
    notify(box(310));
    notify(box(320));
    stop();
    expect(frames.size).toBe(0);
    tick();
    expect(layouts).toEqual([[300, 100], [310, 100]]);
  });
});
