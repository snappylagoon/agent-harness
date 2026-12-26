import { describe, expect, test } from "bun:test";

import { FreezeMark, FreezeRule, MAX_LONG_TASK_MS, MAX_TURN_END_REQUESTS, createFreezeProbe, freezeVerdict } from "@agent-harness/app/lib/FreezeProbe";
import type { FreezeEnv, FreezeReport } from "@agent-harness/app/lib/FreezeProbe";

const clean: FreezeReport = { durationMs: 1000, longTasks: 0, maxLongTaskMs: 0, inertIntervals: [], inertTotalMs: 0, requests: 0, requestsByMark: {}, marks: {} };

describe("freezeVerdict", () => {
  test.each<{ name: string; report: FreezeReport; want: (typeof FreezeRule)[keyof typeof FreezeRule][] }>([
    { name: "clean", report: clean, want: [] },
    { name: "inert after send", report: { ...clean, marks: { send: 100 }, inertIntervals: [{ startMs: 150, endMs: 900 }] }, want: [FreezeRule.InertOn] },
    { name: "inert before send", report: { ...clean, marks: { send: 500 }, inertIntervals: [{ startMs: 10, endMs: 20 }] }, want: [] },
    { name: "inert, no send mark", report: { ...clean, inertIntervals: [{ startMs: 10, endMs: 20 }] }, want: [FreezeRule.InertOn] },
    { name: "long task at the limit", report: { ...clean, maxLongTaskMs: MAX_LONG_TASK_MS }, want: [] },
    { name: "long task over", report: { ...clean, maxLongTaskMs: MAX_LONG_TASK_MS + 1 }, want: [FreezeRule.LongTask] },
    { name: "turn end requests at the limit", report: { ...clean, requestsByMark: { turn_end: MAX_TURN_END_REQUESTS } }, want: [] },
    { name: "turn end requests over", report: { ...clean, requestsByMark: { turn_end: MAX_TURN_END_REQUESTS + 1 } }, want: [FreezeRule.TurnEndRequests] },
    { name: "send requests are not limited", report: { ...clean, requestsByMark: { send: 99 } }, want: [] },
    { name: "all", report: { ...clean, inertIntervals: [{ startMs: 1, endMs: 2 }], maxLongTaskMs: 500, requestsByMark: { turn_end: 50 } }, want: [FreezeRule.InertOn, FreezeRule.LongTask, FreezeRule.TurnEndRequests] },
  ])("$name", ({ report, want }) => {
    expect(freezeVerdict(report)).toEqual(want);
  });
});

describe("probe", () => {
  test("records inert, long tasks and requests per mark window, and restores fetch", () => {
    let clock = 0;
    let onTask: (ms: number) => void = () => undefined;
    let onInert: (on: boolean) => void = () => undefined;
    let onRequest: () => void = () => undefined;
    let fetchRestored = false;
    const env: FreezeEnv = {
      now: () => clock,
      observeLongTasks: (cb) => ((onTask = cb), () => undefined),
      observeInert: (cb) => ((onInert = cb), () => undefined),
      observeRequests: (cb) => ((onRequest = cb), () => void (fetchRestored = true)),
    };
    const probe = createFreezeProbe(env);
    probe.mark(FreezeMark.Send);
    probe.start();
    onRequest();
    clock = 100;
    probe.mark(FreezeMark.Send);
    onRequest();
    onInert(true);
    clock = 400;
    onInert(false);
    onTask(250);
    clock = 500;
    probe.mark(FreezeMark.TurnEnd);
    onRequest();
    onRequest();
    clock = 600;
    onInert(true);
    clock = 700;
    const report = probe.stop();
    expect(fetchRestored).toBe(true);
    expect(report).toEqual({
      durationMs: 700,
      longTasks: 1,
      maxLongTaskMs: 250,
      inertIntervals: [{ startMs: 400 - 300, endMs: 400 }, { startMs: 600, endMs: 700 }],
      inertTotalMs: 400,
      requests: 4,
      requestsByMark: { send: 1, turn_end: 2 },
      marks: { send: 100, turn_end: 500 },
    });
    expect(freezeVerdict(report)).toEqual([FreezeRule.InertOn, FreezeRule.LongTask]);
  });
});
