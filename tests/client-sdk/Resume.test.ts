import { describe, expect, test } from "bun:test";

import { createClient, createLocalClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";

import { authOk, fakeWebSocket, tick } from "./Stubs";
import type { Frame, ServerSocket } from "./Stubs";

// Resume rules of a socket subscription against a fault-injecting server: what each connection does is a script, indexed by the
// connection number. `after` of every subscribe is recorded.

const FAST = { initialMs: 1, maxMs: 2, jitter: 0 };

type Script = (socket: ServerSocket, sub: string, params: Record<string, unknown>) => { cursor: string; then?: () => void };

const rows: { name: string; method: string; params: Record<string, unknown> }[] = [
  { name: "sessions.watch", method: "sessions.watch", params: {} },
  { name: "approvals.watch", method: "approvals.watch", params: {} },
  { name: "jobs.watch", method: "jobs.watch", params: { sessionId: "s1" } },
  { name: "turns.follow", method: "turns.follow", params: { sessionId: "s1", turnId: "t1" } },
  { name: "events.subscribe", method: "events.subscribe", params: { types: ["session.**"] } },
];

function setup(method: string, script: Script, options: { heartbeatMs?: number } = {}) {
  const afters: unknown[] = [];
  const net = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") {
      socket.send(authOk());
    } else if (frame.method === method) {
      const params = frame.params as Record<string, unknown>;
      afters.push(params.after);
      const sub = `sub-${socket.index}`;
      const { cursor, then } = script(socket, sub, params);
      socket.send({ id: frame.id, result: { sub, cursor } });
      then?.();
    }
  });
  const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST, heartbeatMs: options.heartbeatMs ?? 0 });
  return { sdk, net, afters };
}

const open = (sdk: AgentClient, method: string, params: Record<string, unknown>, options: Record<string, unknown> = {}) =>
  (sdk as unknown as { call(method: string, params: unknown, options: unknown): AsyncIterableIterator<Record<string, unknown>> & { cursor: string | null; close(): Promise<void> } }).call(method, params, options);

const note = (socket: ServerSocket, sub: string, cursor: string, event: Frame): void => socket.send({ sub, cursor, event });
const ended = (socket: ServerSocket, sub: string): void => socket.send({ ctl: "closed", sub, reason: "ended" });
const collect = async (stream: AsyncIterable<Record<string, unknown>>): Promise<unknown[]> => {
  const got: unknown[] = [];
  for await (const item of stream) {
    got.push(item);
  }
  return got;
};

describe.each(rows)("resume of $name", ({ method, params }) => {
  test("a drop after the first events and a replayed duplicate: each event once, in order, resumed after the last", async () => {
    const { sdk, afters } = setup(method, (socket, sub) => {
      if (socket.index === 0) {
        return { cursor: "0", then: () => { note(socket, sub, "1", { n: 1 }); note(socket, sub, "2", { n: 2 }); socket.drop(); } };
      }
      return { cursor: "2", then: () => { note(socket, sub, "2", { n: 2 }); note(socket, sub, "3", { n: 3 }); ended(socket, sub); } };
    });
    expect(await collect(open(sdk, method, params))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(afters).toEqual([undefined, "2"]);
  });

  test("a drop before the first event resumes after the head the subscribe answered", async () => {
    const { sdk, afters } = setup(method, (socket, sub) =>
      socket.index === 0 ? { cursor: "7", then: () => socket.drop() } : { cursor: "7", then: () => { note(socket, sub, "8", { n: 8 }); ended(socket, sub); } },
    );
    expect(await collect(open(sdk, method, params))).toEqual([{ n: 8 }]);
    expect(afters).toEqual([undefined, "7"]);
  });

  test("a gap is delivered even at a cursor already seen, and the next resume is after its head", async () => {
    const gap = { kind: "gap", floor: 5, head: 9 };
    const { sdk, afters } = setup(method, (socket, sub) => {
      if (socket.index === 0) {
        return { cursor: "0", then: () => { note(socket, sub, "1", { n: 1 }); socket.drop(); } };
      }
      if (socket.index === 1) {
        return { cursor: "1", then: () => { note(socket, sub, "1", gap); socket.drop(); } };
      }
      return { cursor: "9", then: () => { note(socket, sub, "10", { n: 10 }); ended(socket, sub); } };
    });
    expect(await collect(open(sdk, method, params))).toEqual([{ n: 1 }, gap, { n: 10 }]);
    expect(afters).toEqual([undefined, "1", "9"]);
  });
});

describe("the cursor rule", () => {
  const cases = [
    { name: "an empty cursor", cursor: "" },
    { name: "an opaque cursor", cursor: "c1" },
    { name: "a zero cursor", cursor: "0" },
  ];
  test.each(cases)("$name is delivered but never stored: the resume sends no after", async ({ cursor }) => {
    const { sdk, afters } = setup("sessions.watch", (socket, sub) =>
      socket.index === 0 ? { cursor: "0", then: () => { note(socket, sub, cursor, { n: 1 }); socket.drop(); } } : { cursor: "0", then: () => ended(socket, sub) },
    );
    const stream = open(sdk, "sessions.watch", {});
    expect(await collect(stream)).toEqual([{ n: 1 }]);
    expect(stream.cursor).toBeNull();
    expect(afters).toEqual([undefined, undefined]);
  });

  test("an empty after of the caller is not sent", async () => {
    const { sdk, afters } = setup("sessions.watch", (socket, sub) => ({ cursor: "0", then: () => ended(socket, sub) }));
    await collect(open(sdk, "sessions.watch", { after: "" }));
    expect(afters).toEqual([undefined]);
  });
});

describe("reconnected", () => {
  test("is called once per re-subscribe, never for the first, with the head the subscribe answered", async () => {
    const heads = ["3", "5", "8"];
    const { sdk } = setup("jobs.watch", (socket, sub) => ({
      cursor: heads[socket.index]!,
      then: () => (socket.index < 2 ? socket.drop() : ended(socket, sub)),
    }));
    const calls: unknown[] = [];
    await collect(open(sdk, "jobs.watch", { sessionId: "s1" }, { onReconnected: (info: unknown) => calls.push(info) }));
    expect(calls).toEqual([{ head: 5 }, { head: 8 }]);
  });
});

describe("the bounded queue", () => {
  test("a slow consumer gets one gap instead of an unbounded backlog, and the stream goes on", async () => {
    const { sdk, afters } = setup("sessions.watch", (socket, sub) => ({
      cursor: "0",
      then: () => {
        for (let seq = 1; seq <= 10; seq++) {
          note(socket, sub, String(seq), { n: seq });
        }
        if (socket.index === 0) {
          socket.drop();
        }
      },
    }));
    const stream = open(sdk, "sessions.watch", {}, { maxQueue: 3 });
    await tick(30);
    const first = await stream.next();
    // 1..3 queued, 4 overflowed (gap), 5..6 queued, 7 overflowed (gap), 8..9 queued, 10 overflowed: one gap is left
    expect(first.value).toEqual({ kind: "gap", floor: 9, head: 10 });
    expect(stream.cursor).toBe("10");
    await stream.close();
    expect(afters[0]).toBeUndefined();
  });
});

describe("abort and heartbeat", () => {
  test("an abort while subscribed sends unsubscribe and ends the stream", async () => {
    const { sdk, net } = setup("sessions.watch", () => ({ cursor: "0" }));
    const controller = new AbortController();
    const stream = open(sdk, "sessions.watch", {}, { signal: controller.signal });
    await tick(20);
    controller.abort();
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    await tick(5);
    expect(net.sockets[0]!.server.received).toContainEqual({ ctl: "unsubscribe", sub: "sub-0" });
  });

  test("an abort before the subscribe is answered unsubscribes when the answer comes", async () => {
    let answer: (() => void) | null = null;
    const received: Frame[] = [];
    const net = fakeWebSocket((socket, frame) => {
      received.push(frame);
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "sessions.watch") {
        answer = () => socket.send({ id: frame.id, result: { sub: "late", cursor: "0" } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST, heartbeatMs: 0 });
    const controller = new AbortController();
    const stream = open(sdk, "sessions.watch", {}, { signal: controller.signal });
    await tick(20);
    controller.abort();
    expect(await stream.next()).toEqual({ done: true, value: undefined });
    answer!();
    await tick(10);
    expect(received).toContainEqual({ ctl: "unsubscribe", sub: "late" });
  });

  test("a silent peer drops the socket after twice the heartbeat and the subscription resumes after the head", async () => {
    const { sdk, net, afters } = setup(
      "jobs.watch",
      (socket, sub) => (socket.index === 0 ? { cursor: "4" } : { cursor: "4", then: () => { note(socket, sub, "5", { n: 5 }); ended(socket, sub); } }),
      { heartbeatMs: 10 },
    );
    expect(await collect(open(sdk, "jobs.watch", { sessionId: "s1" }))).toEqual([{ n: 5 }]);
    expect(net.sockets).toHaveLength(2);
    expect(afters).toEqual([undefined, "4"]);
  });
});

describe("in process", () => {
  const local = (items: { cursor: string; event: unknown }[]): AgentClient =>
    createLocalClient(async () => ({}), {
      subscribe: async function* () {
        yield* items;
      },
    });

  test("an empty cursor does not move the resume point; a gap moves it to its head and never back", async () => {
    const gap = { kind: "gap", floor: 1, head: 6 };
    const stream = open(local([{ cursor: "", event: { n: 1 } }, { cursor: "4", event: { n: 4 } }, { cursor: "5", event: gap }, { cursor: "2", event: { n: 2 } }]), "sessions.watch", {});
    const cursors: (string | null)[] = [stream.cursor];
    for await (const _ of stream) {
      cursors.push(stream.cursor);
    }
    expect(cursors).toEqual([null, null, "4", "6", "6"]);
  });
});
