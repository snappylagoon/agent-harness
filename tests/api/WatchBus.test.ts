import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import type { StreamItem } from "@agent-harness/api/Streams";
import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";

import { ANN, cleanup, finishedTurn, startServer } from "./Support";
import type { Running } from "./Support";


let running: Running;
beforeAll(async () => {
  running = await startServer();
});
afterAll(cleanup);

const caller = { caller: ANN, tenant: "default", scopes: ["*"] };
const POSITIVE_INT = /^[1-9][0-9]*$/;

const open = (host: unknown, method: string, params: Record<string, unknown>, abort = new AbortController()) => {
  const context = { host, caller, signal: abort.signal } as unknown as CallContext;
  return { items: HOST_STREAMS[method]!(context, params), abort };
};

async function take(stream: { items: AsyncGenerator<StreamItem, void, undefined>; abort: AbortController }, done: (items: StreamItem[]) => boolean, ms = 8000): Promise<StreamItem[]> {
  const got: StreamItem[] = [];
  const timer = setTimeout(() => stream.abort.abort(), ms);
  try {
    while (!done(got)) {
      const next = await stream.items.next();
      if (next.done === true) {
        break;
      }
      got.push(next.value);
    }
  } finally {
    clearTimeout(timer);
    stream.abort.abort();
    await stream.items.return(undefined);
  }
  return got;
}

const bus = async (): Promise<Bus & { trimTo(floor: number): Promise<void> }> => (await running.host.bus()) as never;
const event = (item: StreamItem): any => item.event;
const watchSessions = (params: Record<string, unknown>) => open(running.host, "sessions.watch", params);

describe("cursors and resume", () => {
  test("sessions.watch: a deleted session reaches a subscriber that never saw it, and `after` replays the missed events once, in order", async () => {
    const a = (await running.host.createSession({ caller: ANN })).session.id;
    const head = await (await bus()).head();
    await running.host.createSession({ caller: ANN });
    await running.host.deleteSession({ caller: ANN, sessionId: a });

    const all = await take(watchSessions({ after: String(head) }), (items) => items.some((item) => event(item).change === "deleted"));
    const cursors = all.map((item) => item.cursor);
    expect(cursors.every((cursor) => POSITIVE_INT.test(cursor))).toBe(true);
    expect(cursors.map(Number)).toEqual([...cursors.map(Number)].sort((x, y) => x - y));
    expect(event(all.at(-1)!)).toEqual({ change: "deleted", session: { id: a } });

    const resumed = await take(watchSessions({ after: all[0]!.cursor }), (items) => items.length >= all.length - 1);
    expect(resumed.map((item) => item.cursor)).toEqual(cursors.slice(1));
  });

  test("memory.watch: resuming after a cursor replays only the later change", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const session = { id: sessionId };
    const head = await (await bus()).head();
    await running.host.addMemory({ caller: ANN, sessionId: session.id, kind: "preference", statement: "Ann keeps owls" });
    await running.host.addMemory({ caller: ANN, sessionId: session.id, kind: "preference", statement: "Ann keeps pelicans" });
    const both = await take(open(running.host, "memory.watch", { sessionId: session.id, after: String(head) }), (items) => items.length >= 2);
    expect(both.map((item) => POSITIVE_INT.test(item.cursor))).toEqual([true, true]);
    const rest = await take(open(running.host, "memory.watch", { sessionId: session.id, after: both[0]!.cursor }), (items) => items.length >= 1);
    expect(rest.map((item) => item.cursor)).toEqual([both[1]!.cursor]);
  });

  test("sessions.watch replays a turn start for an open chat", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const head = await (await bus()).head();
    await (await bus()).publish({ type: EventType.TurnStarted, source: "host", subject: sessionId, data: { session_id: sessionId, tenant: running.host.tenant, turn_id: "t1", state: "running" } });
    const [first] = await take(watchSessions({ sessionId, after: String(head) }), items => items.length >= 1);
    expect(event(first!)).toEqual({ kind: "turn", change: "started", session_id: sessionId, turn_id: "t1" });
  });

  test("sessions.watch: the end-of-turn snapshot is a turn_changes change for the session, and only for it", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const head = await (await bus()).head();
    await (await bus()).publish({ type: EventType.TurnChangesRecorded, source: "host", subject: sessionId, data: { session_id: sessionId, tenant: running.host.tenant, turn_id: "t1", files: 2 } });
    const [first] = await take(watchSessions({ sessionId, after: String(head) }), (items) => items.length >= 1);
    expect(event(first!)).toEqual({ change: "turn_changes", session_id: sessionId, turn_id: "t1", files: 2 });
    const other = await take(watchSessions({ sessionId: "ses_other", after: String(head) }), () => false, 300).catch(() => []);
    expect(other).toEqual([]);
  });

  test("ui.watch: a plugin change is an event with a positive cursor", async () => {
    const head = await (await bus()).head();
    await (await bus()).publish({ type: EventType.UiPluginChanged, source: "host", subject: null, data: { plugin_id: "x", version: "1" } });
    const [first] = await take(open(running.host, "ui.watch", { after: String(head) }), (items) => items.length >= 1);
    expect(first!.cursor).toMatch(POSITIVE_INT);
    expect(event(first!)).toHaveProperty("revision");
  });

  test("more than 200 sessions are all reported", async () => {
    const head = await (await bus()).head();
    const made = new Set<string>();
    for (let index = 0; index < 210; index += 1) {
      made.add((await running.host.createSession({ caller: ANN })).session.id);
    }
    const seen = new Set<string>();
    await take(
      watchSessions({ after: String(head) }),
      (items) => {
        items.forEach((item) => event(item).session?.id !== undefined && seen.add(event(item).session.id));
        return [...made].every((id) => seen.has(id));
      },
      40_000,
    );
    expect([...made].every((id) => seen.has(id))).toBe(true);
  }, 60_000);
});

describe("a bad `after`", () => {
  const watches: readonly (readonly [string, Record<string, unknown>])[] = [
    ["sessions.watch", {}],
    ["approvals.watch", {}],
    ["jobs.watch", { sessionId: "s" }],
    ["ui.watch", {}],
    ["memory.watch", {}],
  ];
  const bad = ["0", "-3", "abc", "1.5", "2025-01-01T00:00:00.000Z|ses_1"];
  test.each(watches.flatMap(([method, params]) => bad.map((after) => [method, params, after] as const)))("%s refuses %p after %p", (method, params, after) => {
    expect(() => open(running.host, method, { ...params, after })).toThrow(expect.objectContaining({ code: "invalid_params" }));
  });
});

describe("with a stub host", () => {
  const stub = (changes: readonly unknown[], extra: Record<string, unknown> = {}) => ({
    tenant: "default",
    bus: async () => ({ head: async () => 7 }),
    changes: async function* () {
      yield* changes;
    },
    withEnv: async (run: (env: unknown) => unknown) => await run({ access: { canView: () => true }, uow: { sessions: { get: async () => ({}) } } }),
    listWaiting: async () => ({ items: [] }),
    listPendingApprovals: async () => [],
    listJobs: async () => [],
    ...extra,
  });

  test("a turn that starts waiting is pushed live on approvals.watch as a `turn` raised event", async () => {
    const waiting = { sessionId: "ses_1", turnId: "trn_1", kind: "approval", askId: "ask_1", tool: "shell", input: {}, title: "Run ls", deadline: null };
    const host = stub([{ seq: 8, kind: "turn_waiting", sessionId: "ses_1", turnId: "trn_1", reason: "approval", askId: "ask_1" }], { listWaiting: async () => ({ items: [waiting] }) });
    const items = await take(open(host, "approvals.watch", {}), (got) => got.length >= 2);
    expect(items.map((item) => item.cursor)).toEqual(["7", "8"]);
    expect(event(items[1]!)).toMatchObject({ change: "raised", turn: { session_id: "ses_1", turn_id: "trn_1", ask_id: "ask_1", kind: "approval" } });
  });

  test("a bus gap is one item with floor and head, and the events after it still come", async () => {
    const host = stub([
      { kind: "gap", floor: 40, head: 90 },
      { seq: 40, kind: "session", change: "deleted", sessionId: "ses_9", tenant: "default", ownerId: ANN.id },
    ]);
    const items = await take(open(host, "sessions.watch", { after: "3" }), (got) => got.length >= 2);
    expect(event(items[0]!)).toEqual({ kind: "gap", floor: 40, head: 90 });
    expect(items[0]!.cursor).toBe("90");
    expect(items[1]).toMatchObject({ cursor: "40", event: { change: "deleted", session: { id: "ses_9" } } });
  });

  test("a subscriber that reads slowly loses nothing", async () => {
    const changes = Array.from({ length: 1500 }, (_, index) => ({ seq: index + 8, kind: "session", change: "deleted", sessionId: `ses_${index}`, tenant: "default", ownerId: ANN.id }));
    const stream = open(stub(changes), "sessions.watch", { after: "1" });
    await Bun.sleep(100);
    const items = await take(stream, (got) => got.length >= 1500);
    expect(items.map((item) => item.cursor)).toEqual(changes.map((change) => String(change.seq)));
  });
});

describe("below the retention floor", () => {
  test("a real subscriber gets one gap item and then the events from the floor", async () => {
    const head = await (await bus()).head();
    await (await bus()).trimTo(head);
    const items = await take(watchSessions({ after: "1" }), (got) => got.some((item) => event(item).kind === "gap"), 4000);
    expect(event(items[0]!)).toEqual({ kind: "gap", floor: head, head });
    expect(items.filter((item) => event(item).kind === "gap")).toHaveLength(1);
  });
});
