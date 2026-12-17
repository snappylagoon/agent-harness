import { afterEach, describe, expect, test } from "bun:test";

import { beginResizeHold, resetResizeHoldForTests } from "../../apps/agent-harness-app/src/lib/ResizeHold";
import { createHoldGate, HoldGateEvent, holdGateTransition, HoldGateKind, IDLE_GATE } from "../../apps/agent-harness-app/src/lib/ResizeHoldGate";
import type { HoldGateState } from "../../apps/agent-harness-app/src/lib/ResizeHoldGate";
import { followSize } from "../../apps/agent-harness-app/src/features/layout/SyncResize";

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
  test("no layout per size change during a hold; one layout after it, in a frame", () => {
    const frames: (() => void)[] = [];
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = { raf: g["requestAnimationFrame"], caf: g["cancelAnimationFrame"], ro: g["ResizeObserver"] };
    let notify: (width: number) => void = () => undefined;
    g["requestAnimationFrame"] = (fn: () => void) => frames.push(fn);
    g["cancelAnimationFrame"] = () => undefined;
    g["ResizeObserver"] = class {
      constructor(cb: (entries: unknown[]) => void) {
        notify = (width) => cb([{ contentRect: { width, height: 100 } }]);
      }
      observe(): void {}
      disconnect(): void {}
    };
    try {
      const sizes: number[][] = [];
      const element = { clientWidth: 300, clientHeight: 100 } as HTMLElement;
      const stop = followSize(element, { layout: (w: number, h: number) => sizes.push([w, h]) } as never);
      expect(sizes).toEqual([[300, 100]]);
      notify(310);
      expect(sizes.length).toBe(2);
      const end = beginResizeHold();
      for (const width of [320, 330, 340]) {
        (element as { clientWidth: number }).clientWidth = width;
        notify(width);
      }
      expect(sizes.length).toBe(2);
      end();
      expect(frames.length).toBe(1);
      frames.shift()?.();
      expect(sizes).toEqual([[300, 100], [310, 100], [340, 100]]);
      stop();
    } finally {
      g["requestAnimationFrame"] = saved.raf;
      g["cancelAnimationFrame"] = saved.caf;
      g["ResizeObserver"] = saved.ro;
    }
  });
});
