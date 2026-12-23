import { describe, expect, test } from "bun:test";

import { AiSlots, delegateSlotsOf, setMaxModelStreams, maxModelStreams, DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES, setDefaultRunningDelegates, defaultRunningDelegates, raiseHostLimits } from "@agent-harness/agent/Slots";

const tick = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 5));

describe("AiSlots transitions", () => {
  test("a place under the limit is held at once, the next waits, a release hands it on in order", async () => {
    const slots = new AiSlots("t");
    const first = (await slots.acquire(1))!;
    const order: string[] = [];
    const second = slots.acquire(1).then((slot) => (order.push("b"), slot!));
    const third = slots.acquire(1).then((slot) => (order.push("c"), slot!));
    await tick();
    expect([slots.running, slots.waiting, order]).toEqual([1, 2, []]);
    first.release();
    const b = await second;
    expect([slots.running, slots.waiting, order]).toEqual([1, 1, ["b"]]);
    b.release();
    (await third).release();
    expect([slots.running, slots.waiting, order]).toEqual([0, 0, ["b", "c"]]);
  });

  test("an abort while pending removes the waiter and holds nothing; the next one still gets its turn", async () => {
    const slots = new AiSlots("t");
    const first = (await slots.acquire(1))!;
    const stop = new AbortController();
    const canceled = slots.acquire(1, stop.signal);
    const next = slots.acquire(1);
    stop.abort();
    expect(await canceled).toBeNull();
    expect(slots.waiting).toBe(1);
    first.release();
    expect((await next)?.waitedMs).toBeGreaterThanOrEqual(0);
    expect(slots.running).toBe(1);
  });

  test("an already aborted signal holds nothing", async () => {
    expect(await new AiSlots("t").acquire(1, AbortSignal.abort())).toBeNull();
  });

  test("a stale second release gives no second place back", async () => {
    const slots = new AiSlots("t");
    const a = (await slots.acquire(2))!;
    const b = (await slots.acquire(2))!;
    a.release();
    a.release();
    expect(slots.running).toBe(1);
    b.release();
    expect(slots.running).toBe(0);
  });

  test.each([
    { name: "lowered limit", limits: [2, 1], held: 1 },
    { name: "same limit", limits: [2, 2], held: 2 },
  ])("each acquire judges its own limit: $name", async ({ limits, held }) => {
    const slots = new AiSlots("t");
    await slots.acquire(limits[0]!);
    void slots.acquire(limits[1]!);
    await tick();
    expect(slots.running).toBe(held);
  });

  test("a chat's slots are dropped when idle, and one chat does not share with another", async () => {
    const a = delegateSlotsOf("chat-a");
    expect(delegateSlotsOf("chat-a")).toBe(a);
    expect(delegateSlotsOf("chat-b")).not.toBe(a);
    (await a.acquire(1))!.release();
    expect(delegateSlotsOf("chat-a")).not.toBe(a);
  });

  test.each([[undefined, DEFAULT_MAX_MODEL_STREAMS], [0, DEFAULT_MAX_MODEL_STREAMS], [2, 2]])("the stream limit %p is %p", (given, expected) => {
    setMaxModelStreams(given);
    expect(maxModelStreams()).toBe(expected);
    setMaxModelStreams(undefined);
  });

  test.each([[undefined, DEFAULT_MAX_RUNNING_DELEGATES], [0, DEFAULT_MAX_RUNNING_DELEGATES], [-2, DEFAULT_MAX_RUNNING_DELEGATES], [2.5, DEFAULT_MAX_RUNNING_DELEGATES], [1, 1], [50, 50]])("the default delegate limit %p is %p", (given, expected) => {
    setDefaultRunningDelegates(given);
    expect(defaultRunningDelegates()).toBe(expected);
    setDefaultRunningDelegates(undefined);
  });

  test("raiseHostLimits raises both process defaults and a call with none restores them", () => {
    raiseHostLimits({ modelStreams: 64, runningDelegates: 32 });
    expect([maxModelStreams(), defaultRunningDelegates()]).toEqual([64, 32]);
    raiseHostLimits();
    expect([maxModelStreams(), defaultRunningDelegates()]).toEqual([DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES]);
  });
});
