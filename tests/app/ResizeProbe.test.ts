import { afterAll, describe, expect, test } from "bun:test";

import { BudgetRule, ProbeCounter, ResizeTarget, budgetVerdict, buildReport, createResizeProbe, dragPath, installResizeProbe, percentile, reportMessage, runDrag } from "@agent-harness/app/lib/ResizeProbe";
import type { ProbeEnv } from "@agent-harness/app/lib/ResizeProbe";

import { releaseDom } from "./Dom";

afterAll(() => releaseDom());

// A fake clock and frame source: every `frame(ms)` advances the clock and runs the pending frame callback.
function fakeEnv() {
  let clock = 0;
  let pending: ((time: number) => void) | undefined;
  let tasks = 0;
  const env: ProbeEnv = {
    now: () => clock,
    requestFrame: (run) => {
      pending = run;
      return 1;
    },
    cancelFrame: () => void (pending = undefined),
    observeLongTasks: () => ({ stop: () => undefined, count: () => tasks }),
  };
  return { env, frame: (ms: number) => { clock += ms; pending?.(clock); }, longTask: () => void (tasks += 1) };
}

describe("percentile", () => {
  test.each([
    { values: [], p: 50, want: 0 },
    { values: [5], p: 99, want: 5 },
    { values: [4, 1, 3, 2], p: 50, want: 2 },
    { values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], p: 95, want: 10 },
    { values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], p: 90, want: 9 },
  ])("nearest rank p$p of $values is $want", ({ values, p, want }) => {
    expect(percentile(values, p)).toBe(want);
  });
});

describe("probe", () => {
  test("a counter is a no-op while disarmed", () => {
    const probe = createResizeProbe(fakeEnv().env);
    probe.count(ProbeCounter.DockLayout);
    probe.arm();
    expect(probe.disarm().counters).toEqual({});
  });

  test("armed, it counts, samples frame deltas and reports the long tasks; arming again resets", () => {
    const { env, frame, longTask } = fakeEnv();
    const probe = createResizeProbe(env);
    probe.arm();
    frame(16);
    frame(16);
    frame(30);
    frame(16);
    probe.count(ProbeCounter.DockLayout);
    probe.count(ProbeCounter.DockLayout);
    probe.count(ProbeCounter.PtyResize);
    longTask();
    const report = probe.disarm();
    expect(report).toEqual({ durationMs: 78, frames: 3, p50: 16, p95: 30, p99: 30, maxFrameMs: 30, droppedFramesOver20ms: 1, droppedFrameRatio: 0.33, widthWritesPerFrame: 0, layoutCallsPerFrame: 0.67, longTasks: 1, counters: { dock_layout: 2, pty_resize: 1 } });
    probe.count(ProbeCounter.DockLayout);
    probe.arm();
    expect(probe.disarm().counters).toEqual({});
  });

  test("the report of no frames is all zeros", () => {
    expect(buildReport({ durationMs: 0, deltas: [], longTasks: 0, counters: {} })).toMatchObject({ frames: 0, p50: 0, p99: 0, maxFrameMs: 0 });
  });

  test.each([
    { name: "10 frames, 2 writes and 1 layout each", frames: 10, counters: { drag_width_write: 20, dock_layout: 10 }, writes: 2, layouts: 1 },
    { name: "no frames", frames: 0, counters: { drag_width_write: 5, dock_layout: 5 }, writes: 0, layouts: 0 },
  ])("per-frame numbers: $name", ({ frames, counters, writes, layouts }) => {
    const report = buildReport({ durationMs: 1, deltas: Array(frames).fill(16), longTasks: 0, counters });
    expect([report.widthWritesPerFrame, report.layoutCallsPerFrame]).toEqual([writes, layouts]);
  });

  test.each([
    { name: "no frames", deltas: [], want: 0 },
    { name: "1 of 4 over 20 ms", deltas: [16, 16, 16, 30], want: 0.25 },
  ])("dropped frame ratio: $name", ({ deltas, want }) => {
    expect(buildReport({ durationMs: 1, deltas, longTasks: 0, counters: {} }).droppedFrameRatio).toBe(want);
  });

  test("the log message fits the client log limit", () => {
    const counters = Object.fromEntries(Object.values(ProbeCounter).map((name) => [name, 123456]));
    expect(reportMessage(buildReport({ durationMs: 1, deltas: [16], longTasks: 0, counters })).length).toBeLessThanOrEqual(200);
  });
});

describe("budgetVerdict", () => {
  const ok = { durationMs: 1, frames: 100, p50: 16, p95: 18, p99: 19, maxFrameMs: 19, droppedFramesOver20ms: 0, droppedFrameRatio: 0, widthWritesPerFrame: 2, layoutCallsPerFrame: 1, longTasks: 0, counters: {} };
  test.each([
    { name: "within budget", patch: {}, want: [] },
    { name: "p95 over", patch: { p95: 21 }, want: [BudgetRule.P95] },
    { name: "dropped ratio over", patch: { droppedFrameRatio: 0.06 }, want: [BudgetRule.Dropped] },
    { name: "3 width writes per frame", patch: { widthWritesPerFrame: 3 }, want: [BudgetRule.WidthWrites] },
    { name: "2 layout calls per frame", patch: { layoutCallsPerFrame: 2 }, want: [BudgetRule.LayoutCalls] },
  ])("$name", ({ patch, want }) => {
    expect(budgetVerdict({ ...ok, ...patch })).toEqual(want);
  });
});

test("the drag path goes out to the distance and comes back to 0", () => {
  const path = dragPath(100, 10);
  expect(path).toHaveLength(10);
  expect(Math.max(...path)).toBe(100);
  expect(path.at(-1)).toBe(0);
});

describe("run", () => {
  const handle = (name: string) => {
    document.body.innerHTML = `<div data-resize-handle="${name}"></div>`;
    const element = document.querySelector<HTMLElement>(`[data-resize-handle="${name}"]`)!;
    const seen: { type: string; x: number }[] = [];
    for (const type of ["pointerdown", "pointermove", "pointerup"]) element.addEventListener(type, (event) => void seen.push({ type, x: (event as MouseEvent).clientX }));
    return seen;
  };

  test("it presses, moves along the path and releases on the handle, and returns a report", async () => {
    const seen = handle("left");
    const report = await runDrag(createResizeProbe(), { target: ResizeTarget.Left, distancePx: 40, steps: 4, stepDelayMs: 1 });
    expect(seen.map((event) => event.type)).toEqual(["pointerdown", "pointermove", "pointermove", "pointermove", "pointermove", "pointerup"]);
    expect(seen.filter((event) => event.type === "pointermove").map((event) => event.x)).toEqual([20, 40, 20, 0]);
    expect(report.frames).toBeGreaterThanOrEqual(0); // no budget is asserted: a test DOM cannot measure speed
  });

  test("the right handle is dragged the other way", async () => {
    const seen = handle("right");
    await runDrag(createResizeProbe(), { target: ResizeTarget.Right, distancePx: 40, steps: 2, stepDelayMs: 1 });
    expect(seen.filter((event) => event.type === "pointermove").map((event) => event.x)).toEqual([-40, 0]);
  });

  test("a missing handle is an error, and the probe is left disarmed", async () => {
    document.body.innerHTML = "";
    const probe = createResizeProbe();
    await expect(runDrag(probe, { target: ResizeTarget.Dock })).rejects.toThrow("no handle");
    expect(probe.armed()).toBe(false);
  });

  test("window.__resizeProbe.run logs one RESIZE_PROBE line and calls the reporter", async () => {
    handle("left");
    const lines: string[] = [];
    const original = console.info;
    console.info = (line: string) => void lines.push(line);
    const reported: string[] = [];
    try {
      installResizeProbe(window as never, (options) => void reported.push(options.target));
      const api = (window as unknown as { __resizeProbe: { run: (o: object) => Promise<unknown> } }).__resizeProbe;
      await api.run({ target: "left", steps: 2, stepDelayMs: 1 });
    } finally {
      console.info = original;
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith("RESIZE_PROBE {");
    expect(reported).toEqual(["left"]);
  });
});
