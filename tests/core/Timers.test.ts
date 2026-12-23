import { describe, expect, test } from "bun:test";

import { DEFAULT_TIMER_OPTIONS, MISSED, TimerEventKind, TimerState, type Timer, type TimerSchedule, nextDue, parseCron, scheduleProblem, stepTimer, wakeKey } from "@agent-harness/core";

const at = (iso: string) => new Date(iso);

describe("parseCron", () => {
  test.each([
    ["* * * * *", true],
    ["*/15 9-17 * * 1-5", true],
    ["0 0 1,15 * *", true],
    ["0 9 * * 7", true],
    ["* * * *", false],
    ["60 * * * *", false],
    ["* 24 * * *", false],
    ["*/0 * * * *", false],
    ["5-1 * * * *", false],
    ["a * * * *", false],
  ])("%s is valid: %p", (expression, ok) => {
    expect(parseCron(expression).ok).toBe(ok);
  });
});

describe("nextDue", () => {
  const cron = (expression: string, timezone?: string): TimerSchedule => ({ kind: "cron", expression, ...(timezone === undefined ? {} : { timezone }) });

  test.each([
    ["a cron minute step", cron("*/15 * * * *", "UTC"), "2026-12-23T10:07:30Z", "2026-12-23T10:15:00.000Z"],
    ["a cron on the exact minute moves to the next match", cron("*/15 * * * *", "UTC"), "2026-12-23T10:15:00Z", "2026-12-23T10:30:00.000Z"],
    ["a cron daily time later today", cron("30 14 * * *", "UTC"), "2026-12-23T10:00:00Z", "2026-12-23T14:30:00.000Z"],
    ["a cron daily time already past goes to tomorrow", cron("30 8 * * *", "UTC"), "2026-12-23T10:00:00Z", "2026-12-24T08:30:00.000Z"],
    ["a cron on weekdays skips the weekend (2026-12-26 is a Saturday)", cron("0 9 * * 1-5", "UTC"), "2026-12-25T10:00:00Z", "2026-12-28T09:00:00.000Z"],
    ["a cron day of month", cron("0 0 1 * *", "UTC"), "2026-12-23T10:00:00Z", "2027-01-01T00:00:00.000Z"],
    ["a cron in a zone east of UTC (Lisbon is UTC in winter)", cron("0 9 * * *", "Europe/Lisbon"), "2026-12-23T10:00:00Z", "2026-12-24T09:00:00.000Z"],
    ["a cron in a zone with an offset (Tokyo is UTC+9)", cron("0 9 * * *", "Asia/Tokyo"), "2026-12-23T10:00:00Z", "2026-12-24T00:00:00.000Z"],
    ["an at in the future", { kind: "at", at: "2026-12-24T08:00:00Z" }, "2026-12-23T10:00:00Z", "2026-12-24T08:00:00.000Z"],
    ["an at in the past has none", { kind: "at", at: "2026-12-22T08:00:00Z" }, "2026-12-23T10:00:00Z", null],
    ["an every counted from now", { kind: "every", every_seconds: 600 }, "2026-12-23T10:00:00Z", "2026-12-23T10:10:00.000Z"],
    ["an every counted from its start, not from now", { kind: "every", every_seconds: 600, starts_at: "2026-12-23T09:00:00Z" }, "2026-12-23T10:04:00Z", "2026-12-23T10:10:00.000Z"],
    ["an every that has not started yet waits for its start", { kind: "every", every_seconds: 600, starts_at: "2026-12-24T09:00:00Z" }, "2026-12-23T10:04:00Z", "2026-12-24T09:00:00.000Z"],
  ] as [string, TimerSchedule, string, string | null][])("%s", (_name, schedule, after, expected) => {
    expect(nextDue(schedule, at(after))?.toISOString() ?? null).toBe(expected);
  });

  test("a cron that never matches (31 February) has none", () => {
    expect(nextDue({ kind: "cron", expression: "0 0 31 2 *", timezone: "UTC" }, at("2026-12-23T10:00:00Z"))).toBeNull();
  });
});

describe("scheduleProblem", () => {
  test.each([
    ["a good cron", { kind: "cron", expression: "0 9 * * *", timezone: "Europe/Lisbon" }, null],
    ["a bad cron", { kind: "cron", expression: "nope", timezone: "UTC" }, "a cron expression has 5 fields (minute hour day-of-month month day-of-week), this has 1"],
    ["a bad zone", { kind: "cron", expression: "0 9 * * *", timezone: "Mars/Base" }, "'Mars/Base' is not a time zone"],
  ] as [string, TimerSchedule, string | null][])("%s", (_name, schedule, problem) => {
    expect(scheduleProblem(schedule)).toBe(problem);
  });
});

describe("stepTimer", () => {
  const NOW = at("2026-12-23T10:00:00Z");
  const timer = (over: Partial<Timer> = {}): Timer => ({
    id: "t1", tenant: "default", sessionId: "s1", name: "check", schedule: { kind: "every", every_seconds: 600 }, template: "Check the build.", tools: ["bash"], access: "read",
    state: TimerState.Active, nextDueAt: at("2026-12-23T09:59:00Z"), lastFiredAt: null, fireCount: 0, failures: 0, error: null, createdBy: "ann", createdAt: at("2026-12-23T09:00:00Z"), updatedAt: at("2026-12-23T09:00:00Z"), ...over,
  });
  const due = { kind: TimerEventKind.Due, now: NOW } as const;

  test.each([
    ["a due recurring timer starts a wake and moves to the next time", timer(), due, TimerState.Active, "2026-12-23T09:59:00.000Z", "2026-12-23T10:10:00.000Z", 1],
    ["a timer not due yet does nothing", timer({ nextDueAt: at("2026-12-23T10:05:00Z") }), due, TimerState.Active, null, "2026-12-23T10:05:00.000Z", 0],
    ["a paused timer is not due", timer({ state: TimerState.Paused }), due, TimerState.Paused, null, "2026-12-23T09:59:00.000Z", 0],
    ["a due at timer fires once and is done", timer({ schedule: { kind: "at", at: "2026-12-23T09:59:00Z" } }), due, TimerState.Done, "2026-12-23T09:59:00.000Z", null, 1],
    ["an at timer overdue past the grace is done, missed, with no wake", timer({ schedule: { kind: "at", at: "2026-12-23T07:00:00Z" }, nextDueAt: at("2026-12-23T07:00:00Z") }), due, TimerState.Done, null, null, 0],
    ["a recurring timer far overdue fires once and skips ahead", timer({ nextDueAt: at("2026-12-22T00:00:00Z") }), due, TimerState.Active, "2026-12-22T00:00:00.000Z", "2026-12-23T10:10:00.000Z", 1],
  ] as [string, Timer, Parameters<typeof stepTimer>[1], TimerState, string | null, string | null, number][])("%s", (_name, before, event, state, wake, next, count) => {
    const step = stepTimer(before, event);
    expect([step.timer.state, step.wake?.dueAt.toISOString() ?? null, step.timer.nextDueAt?.toISOString() ?? null, step.timer.fireCount - before.fireCount]).toEqual([state, wake, next, count]);
  });

  test("a missed at timer says so", () => {
    const step = stepTimer(timer({ schedule: { kind: "at", at: "2026-12-23T07:00:00Z" }, nextDueAt: at("2026-12-23T07:00:00Z") }), due);
    expect(step.timer.error).toBe(MISSED);
  });

  test.each([
    ["pause an active timer", timer(), TimerEventKind.Pause, TimerState.Active, TimerState.Paused],
    ["pause a paused timer changes nothing", timer({ state: TimerState.Paused }), TimerEventKind.Pause, TimerState.Paused, TimerState.Paused],
    ["resume a paused timer", timer({ state: TimerState.Paused }), TimerEventKind.Resume, TimerState.Paused, TimerState.Active],
    ["resume an active timer changes nothing", timer(), TimerEventKind.Resume, TimerState.Active, TimerState.Active],
    ["cancel an active timer", timer(), TimerEventKind.Cancel, TimerState.Active, TimerState.Canceled],
    ["cancel a paused timer", timer({ state: TimerState.Paused }), TimerEventKind.Cancel, TimerState.Paused, TimerState.Canceled],
    ["every event on a done timer is stale", timer({ state: TimerState.Done }), TimerEventKind.Cancel, TimerState.Done, TimerState.Done],
    ["every event on a failed timer is stale", timer({ state: TimerState.Failed }), TimerEventKind.Resume, TimerState.Failed, TimerState.Failed],
  ] as [string, Timer, "pause" | "resume" | "cancel", TimerState, TimerState][])("%s", (_name, before, kind, _from, to) => {
    expect(stepTimer(before, { kind, now: NOW }).timer.state).toBe(to);
  });

  test("a resumed timer does not catch up: its next time is computed from now", () => {
    const resumed = stepTimer(timer({ state: TimerState.Paused, nextDueAt: at("2026-12-20T00:00:00Z") }), { kind: TimerEventKind.Resume, now: NOW }).timer;
    expect(resumed.nextDueAt?.toISOString()).toBe("2026-12-23T10:10:00.000Z");
  });

  test.each([
    [0, TimerState.Active, 1],
    [1, TimerState.Active, 2],
    [2, TimerState.Failed, 3],
  ])("a refusal after %p in a row leaves the timer %s with %p failures", (before, state, failures) => {
    const step = stepTimer(timer({ failures: before }), { kind: TimerEventKind.Refused, now: NOW, error: "session_not_found" });
    expect([step.timer.state, step.timer.failures, step.timer.error]).toEqual([state, failures, "session_not_found"]);
    expect(DEFAULT_TIMER_OPTIONS.maxFailures).toBe(3);
  });

  test("a delivered wake clears the failures", () => {
    const step = stepTimer(timer({ failures: 2, error: "boom" }), { kind: TimerEventKind.Delivered, now: NOW });
    expect([step.timer.failures, step.timer.error]).toEqual([0, null]);
  });

  test("the idempotency key names the timer and the due time", () => {
    expect(wakeKey({ id: "t1" }, at("2026-12-23T09:59:00Z"))).toBe("timer:t1:2026-12-23T09:59:00.000Z");
  });
});
