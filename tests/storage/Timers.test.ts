import { describe, expect, test } from "bun:test";

import { type Timer, TimerState } from "@agent-harness/core";
import { fresh } from "../db/support";

const at = (iso: string) => new Date(iso);
const timer = (id: string, over: Partial<Timer> = {}): Timer => ({
  id, tenant: "t1", sessionId: "s1", name: id, schedule: { kind: "every", every_seconds: 600 }, template: "Check.", tools: ["bash"], access: "read", state: TimerState.Active,
  nextDueAt: at("2026-12-23T10:00:00Z"), lastFiredAt: null, fireCount: 0, failures: 0, error: null, createdBy: "ann", createdAt: at("2026-12-23T09:00:00Z"), updatedAt: at("2026-12-23T09:00:00Z"), ...over,
});

describe("timers", () => {
  test("a timer round-trips with its dates, schedule and tools", async () => {
    const { uow } = fresh();
    await uow.timers.add(timer("a", { schedule: { kind: "cron", expression: "0 9 * * *", timezone: "Europe/Lisbon" }, tools: ["bash", "file_read"] }));
    await uow.commit();
    expect(await uow.timers.get("t1", "a")).toEqual(timer("a", { schedule: { kind: "cron", expression: "0 9 * * *", timezone: "Europe/Lisbon" }, tools: ["bash", "file_read"] }));
    expect(await uow.timers.get("t2", "a")).toBeNull();
  });

  test("due holds the active timers whose time has come, oldest first", async () => {
    const { uow } = fresh();
    await uow.timers.add(timer("late", { nextDueAt: at("2026-12-23T09:30:00Z") }));
    await uow.timers.add(timer("now", { nextDueAt: at("2026-12-23T10:00:00Z") }));
    await uow.timers.add(timer("future", { nextDueAt: at("2026-12-23T11:00:00Z") }));
    await uow.timers.add(timer("paused", { state: TimerState.Paused, nextDueAt: at("2026-12-23T09:00:00Z") }));
    await uow.commit();
    expect((await uow.timers.due(at("2026-12-23T10:00:00Z"), 10)).map((row) => row.id)).toEqual(["late", "now"]);
    expect((await uow.timers.due(at("2026-12-23T10:00:00Z"), 1)).map((row) => row.id)).toEqual(["late"]);
  });

  test("only one writer moves a due timer: the second sees it already moved", async () => {
    const { uow } = fresh();
    const before = timer("a");
    await uow.timers.add(before);
    await uow.commit();
    const expected = { state: before.state, nextDueAt: before.nextDueAt };
    expect(await uow.timers.move({ ...before, nextDueAt: at("2026-12-23T10:10:00Z"), fireCount: 1 }, expected)).toBe(true);
    expect(await uow.timers.move({ ...before, nextDueAt: at("2026-12-23T10:10:00Z"), fireCount: 1 }, expected)).toBe(false);
    expect((await uow.timers.get("t1", "a"))?.fireCount).toBe(1);
  });

  test.each([
    ["an active and a paused timer count", [TimerState.Active, TimerState.Paused], 2],
    ["done, canceled and failed timers do not", [TimerState.Done, TimerState.Canceled, TimerState.Failed], 0],
  ])("countOpen: %s", async (_name, states, expected) => {
    const { uow } = fresh();
    for (const [index, state] of states.entries()) await uow.timers.add(timer(`x${index}`, { state }));
    await uow.timers.add(timer("other", { sessionId: "s2" }));
    await uow.commit();
    expect(await uow.timers.countOpen("t1", "s1")).toBe(expected);
  });

  test("list narrows by session and state", async () => {
    const { uow } = fresh();
    await uow.timers.add(timer("a"));
    await uow.timers.add(timer("b", { state: TimerState.Paused }));
    await uow.timers.add(timer("c", { sessionId: "s2" }));
    await uow.commit();
    expect((await uow.timers.list("t1", { sessionId: "s1" })).map((row) => row.id)).toEqual(["a", "b"]);
    expect((await uow.timers.list("t1", { state: TimerState.Paused })).map((row) => row.id)).toEqual(["b"]);
  });
});
