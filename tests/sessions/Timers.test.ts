import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core";
import type { TimerSchedule } from "@agent-harness/core";
import { cancelTimer, createTimer, fireDueTimers, listTimers, pauseTimer, resumeTimer, type TimerWake } from "@agent-harness/sessions/services/Timers";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const bob = AiCallerSchema.parse({ id: "bob" });
const EVERY_10_MIN: TimerSchedule = { kind: "every", every_seconds: 600 };

async function world() {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  const wakes: TimerWake[] = [];
  const pass = async (refuse: string | null = null) =>
    fireDueTimers(async (work) => { const out = await work(made.env); await made.env.uow.commit(); return out; }, { wake: async (wake) => { if (refuse !== null) throw new Error(refuse); wakes.push(wake); } });
  const create = async (over: Partial<Parameters<typeof createTimer>[1]> = {}) =>
    createTimer(made.env, { caller: ann, sessionId: made.session.id, name: "check", schedule: EVERY_10_MIN, template: "Check the build.", tools: ["bash"], access: "read", ...over });
  return { ...made, wakes, pass, create };
}

describe("createTimer", () => {
  test("stores the timer with its first time and shows what the person approves", async () => {
    const w = await world();
    const { timer, approval } = await w.create({ tools: ["bash", "file_read"], access: "write" });
    expect(approval).toEqual({ tools: ["bash", "file_read"], access: "write" });
    expect(timer).toMatchObject({ state: "active", fireCount: 0, createdBy: "ann" });
    expect(timer.nextDueAt?.getTime()).toBe(w.clock.now().getTime() + 600_000);
    expect(await listTimers(w.env, { caller: ann, sessionId: w.session.id })).toHaveLength(1);
  });

  test.each([
    ["no name", { name: " " }, "invalid_input"],
    ["no template", { template: "" }, "invalid_input"],
    ["a cron that is not one", { schedule: { kind: "cron", expression: "nope" } as TimerSchedule }, "invalid_input"],
    ["an at time in the past", { schedule: { kind: "at", at: "2020-01-01T00:00:00Z" } as TimerSchedule }, "invalid_input"],
  ])("refuses %s", async (_name, over, code) => {
    const w = await world();
    await expect(w.create(over)).rejects.toMatchObject({ code });
  });

  test("refuses the timer past the limit of the session; a canceled one frees a place", async () => {
    const w = await world();
    const first = await w.create({ maxPerSession: 1 });
    await expect(w.create({ maxPerSession: 1 })).rejects.toMatchObject({ code: "limit_reached" });
    await cancelTimer(w.env, { caller: ann, timerId: first.timer.id });
    await w.env.uow.commit();
    await expect(w.create({ maxPerSession: 1 })).resolves.toBeDefined();
  });

  test("a person who cannot see the session cannot set a timer on it", async () => {
    const w = await world();
    await expect(createTimer(w.env, { caller: bob, sessionId: w.session.id, name: "x", schedule: EVERY_10_MIN, template: "t", tools: [], access: "read" })).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("fireDueTimers", () => {
  test("starts nothing before the time and one wake at it, with the template, the reference and the key of the firing", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    expect(await w.pass()).toMatchObject({ fired: [] });
    w.clock.advance(600);
    expect(await w.pass()).toMatchObject({ fired: [timer.id] });
    expect(w.wakes).toHaveLength(1);
    expect(w.wakes[0]!.message.startsWith("Check the build.\n\n")).toBe(true);
    expect(JSON.parse(w.wakes[0]!.message.split("\n\n")[1]!)).toMatchObject({ timer_id: timer.id, fire_count: 1, due_at: timer.nextDueAt!.toISOString() });
    expect(w.wakes[0]!.idempotencyKey).toBe(`timer:${timer.id}:${timer.nextDueAt!.toISOString()}`);
  });

  test("a second pass at the same time starts nothing: the timer moved on", async () => {
    const w = await world();
    await w.create();
    await w.env.uow.commit();
    w.clock.advance(600);
    await w.pass();
    await w.pass();
    expect(w.wakes).toHaveLength(1);
    w.clock.advance(600);
    await w.pass();
    expect(w.wakes.map((wake) => wake.idempotencyKey)).toHaveLength(2);
    expect(new Set(w.wakes.map((wake) => wake.idempotencyKey)).size).toBe(2);
  });

  test("a recurring timer that missed many times fires once", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    w.clock.advance(3 * 24 * 3600);
    await w.pass();
    expect(w.wakes).toHaveLength(1);
    expect((await w.env.uow.timers.get(timer.id))!.nextDueAt!.getTime()).toBeGreaterThan(w.clock.now().getTime());
  });

  test("an at timer fires once and is done; one overdue past the grace is closed missed, with no wake", async () => {
    const w = await world();
    const soon = new Date(w.clock.now().getTime() + 60_000).toISOString();
    const a = await w.create({ schedule: { kind: "at", at: soon } });
    const b = await w.create({ name: "late", schedule: { kind: "at", at: soon } });
    await w.env.uow.commit();
    w.clock.advance(60 + 2 * 3600);
    await w.pass();
    expect(w.wakes).toHaveLength(0);
    expect((await w.env.uow.timers.get(a.timer.id))).toMatchObject({ state: "done", error: "missed" });
    expect((await w.env.uow.timers.get(b.timer.id))).toMatchObject({ state: "done", error: "missed" });
    const c = await w.create({ name: "on time", schedule: { kind: "at", at: new Date(w.clock.now().getTime() + 60_000).toISOString() } });
    await w.env.uow.commit();
    w.clock.advance(61);
    await w.pass();
    expect(w.wakes).toHaveLength(1);
    expect(await w.env.uow.timers.get(c.timer.id)).toMatchObject({ state: "done", fireCount: 1, error: null });
  });

  test("a refused wake keeps the time and tries again; the third refusal in a row fails the timer", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    w.clock.advance(600);
    for (const [index, state] of (["active", "active", "failed"] as const).entries()) {
      expect(await w.pass("session_not_found")).toMatchObject({ refused: [timer.id] });
      expect(await w.env.uow.timers.get(timer.id)).toMatchObject({ state, failures: index + 1, error: "session_not_found", fireCount: 0 });
    }
    expect(await w.pass()).toMatchObject({ fired: [] });
  });

  test("a wake that works clears the failures", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    w.clock.advance(600);
    await w.pass("busy");
    await w.pass();
    expect(await w.env.uow.timers.get(timer.id)).toMatchObject({ state: "active", failures: 0, error: null, fireCount: 1 });
  });
});

describe("pause, resume, cancel", () => {
  test("a paused timer does not fire; resumed, it does not catch up", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    await pauseTimer(w.env, { caller: ann, timerId: timer.id });
    await w.env.uow.commit();
    w.clock.advance(3600);
    await w.pass();
    expect(w.wakes).toHaveLength(0);
    const resumed = await resumeTimer(w.env, { caller: ann, timerId: timer.id });
    await w.env.uow.commit();
    expect(resumed.nextDueAt!.getTime()).toBe(w.clock.now().getTime() + 600_000);
    await w.pass();
    expect(w.wakes).toHaveLength(0);
  });

  test("a canceled timer never fires and cancel again changes nothing", async () => {
    const w = await world();
    const { timer } = await w.create();
    await w.env.uow.commit();
    expect((await cancelTimer(w.env, { caller: ann, timerId: timer.id })).state).toBe("canceled");
    await w.env.uow.commit();
    expect((await cancelTimer(w.env, { caller: ann, timerId: timer.id })).state).toBe("canceled");
    w.clock.advance(3600);
    await w.pass();
    expect(w.wakes).toHaveLength(0);
  });

  test("an unknown timer is not found", async () => {
    const w = await world();
    await expect(cancelTimer(w.env, { caller: ann, timerId: "nope" })).rejects.toMatchObject({ code: "timer_not_found" });
  });
});
