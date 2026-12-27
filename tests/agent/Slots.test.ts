import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";

import { adjustWindow, modelAdmission } from "@agent-harness/agent/ModelAdmission";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiSlots, modelStreamSlots, delegateSlotsOf, setMaxModelStreams, maxModelStreams, DEFAULT_MAX_MODEL_STREAMS, DEFAULT_MAX_RUNNING_DELEGATES, setDefaultRunningDelegates, defaultRunningDelegates, raiseHostLimits } from "@agent-harness/agent/Slots";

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

describe("slot admission diagnostics", () => {
  let dir: string | undefined;
  afterEach(() => {
    resetHostLogForTests();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    setMaxModelStreams(undefined);
  });

  function records() {
    flushHostLog();
    return readFileSync(join(dir!, "host.log"), "utf8").trim().split("\n")
      .map((line) => JSON.parse(line)).filter((row) => row.what === "ai_slot");
  }

  function startLog(): void {
    resetHostLogForTests();
    dir = mkdtempSync(join(tmpdir(), "ah-slot-"));
    configureHostLog({ dir });
  }

  test.each(["grant", "cancel", "pre_abort"])("%s records one admission outcome with its actual wait", async (outcome) => {
    startLog();
    const slots = new AiSlots("delegates:diagnostics");
    const first = (await slots.acquire(1))!;
    const stop = new AbortController();
    if (outcome === "pre_abort") stop.abort();
    const pending = slots.acquire(1, stop.signal);
    await tick();
    if (outcome === "grant") first.release();
    else stop.abort();
    const slot = await pending;
    stop.abort(); // A stale abort after grant must not produce a cancellation.
    slot?.release();
    first.release();
    const rows = records();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ state: "held", queued: false, waitedMs: 0 });
    expect(rows[1]).toMatchObject({
      pool: "delegates:diagnostics", state: outcome === "grant" ? "held" : "canceled",
      kind: outcome === "grant" ? "job_start" : "job_end", queued: outcome !== "pre_abort",
      limit: 1, limitSource: "acquire_argument", running: 1, waiting: 0,
    });
    if (outcome === "pre_abort") expect(rows[1].waitedMs).toBe(0);
    else expect(rows[1].waitedMs).toBeGreaterThan(0);
    if (slot !== null) expect(rows[1].waitedMs).toBe(slot.waitedMs);
  });

  test("stream diagnostics retain the admission limit when the process default changes", async () => {
    startLog();
    setMaxModelStreams(1);
    const first = (await modelStreamSlots.acquire(maxModelStreams()))!;
    const pending = modelStreamSlots.acquire(maxModelStreams());
    setMaxModelStreams(2);
    first.release();
    (await pending)!.release();
    expect(records()[1]).toMatchObject({ pool: "model_streams", limit: 1, limitSource: "max_model_streams", queued: true });
  });

  test("a higher-limit arrival cannot bypass the head; canceling the head pumps capacity", async () => {
    const slots = new AiSlots("mixed");
    const held = (await slots.acquire(1))!;
    const stop = new AbortController();
    const head = slots.acquire(1, stop.signal);
    const next = slots.acquire(3);
    expect([slots.running, slots.waiting]).toEqual([1, 2]);
    stop.abort();
    expect(await head).toBeNull();
    const granted = (await next)!;
    expect([slots.running, slots.waiting]).toEqual([2, 0]);
    granted.release();
    held.release();
  });
});

describe("adaptive model admission", () => {
  const full = { limit: 8, growAt: 0, resumeAt: 0 };
  test("healthy demand grows by one and sustained timer lag halves admission", () => {
    const late = { kind: "sample", now: 100, lateMs: 65 } as const;
    const once = adjustWindow(full, late, 16);
    expect(once.limit).toBe(8);
    const reduced = adjustWindow(once, { ...late, now: 200 }, 16);
    expect(reduced.limit).toBe(4);
    expect(adjustWindow(reduced, { kind: "sample", now: 201, lateMs: 0 }, 16)).toEqual(reduced);
    expect(adjustWindow(reduced, { kind: "sample", now: 1300, lateMs: 0 }, 16).limit).toBe(5);
  });

  test("overlapping retry windows extend the pause without cutting twice", () => {
    const cut = adjustWindow(full, { kind: "throttle", now: 100, retryMs: 500 }, 16);
    expect(adjustWindow(cut, { kind: "throttle", now: 200, retryMs: 700 }, 16)).toMatchObject({ limit: 4, resumeAt: 900 });
  });

  test("a throttled provider blocks its own models while another provider runs", async () => {
    const a = modelAdmission("slow:a")!;
    const stop = new AbortController();
    a.throttle({ kind: AiCallErrorKind.Throttle, status: 429, message: "limited", retryable: true, partial: null, code: "fixture" });
    const waiting = modelAdmission("slow:b")!.acquire(stop.signal);
    const free = await modelAdmission("other:a")!.acquire(stop.signal);
    try {
      expect(free).not.toBeNull();
      expect(modelStreamSlots.running).toBe(1);
      stop.abort();
      expect(await waiting).toBeNull();
    } finally { free?.release(); }
  });

  test("a healthy provider admits nine overlapping calls without a release", async () => {
    const stop = new AbortController();
    const provider = modelAdmission("healthy:model")!;
    const deadline = setTimeout(() => stop.abort(), 3000);
    const slots = await Promise.all(Array.from({ length: 9 }, () => provider.acquire(stop.signal)));
    try {
      expect(slots.filter(Boolean)).toHaveLength(9);
      expect(modelStreamSlots.running).toBe(9);
    } finally {
      clearTimeout(deadline);
      for (const slot of slots) slot?.release();
    }
  });

  test("an explicit stream limit keeps fixed admission", () => {
    setMaxModelStreams(2);
    try { expect(modelAdmission("manual:a")).toBeNull(); }
    finally { setMaxModelStreams(undefined); }
  });
});
