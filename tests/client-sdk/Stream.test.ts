import { describe, expect, test } from "bun:test";

import { WS_PATH, WS_SUBPROTOCOL } from "@agent-harness/protocol";
import { AgentError, createClient } from "@agent-harness/client-sdk/index";

import { authOk, feedEnd, feedLine, tick, fakeWebSocket } from "./Stubs";
import type { Frame, ServerSocket } from "./Stubs";

const FAST = { initialMs: 1, maxMs: 2, jitter: 0 };

/** A server that follows `turns.follow`: it pushes the log after the cursor, drops the first connection after `dropAfter` events, and replays one event too many on a resume. */
function feedServer(log: Frame[], dropAfter: number | null = null) {
  const subscribes: Frame[] = [];
  const net = fakeWebSocket((socket: ServerSocket, frame) => {
    if (frame.ctl === "auth.hello") {
      socket.send(authOk());
    } else if (frame.method === "turns.follow") {
      const params = frame.params as { after?: string };
      subscribes.push(params);
      socket.send({ id: frame.id, result: { sub: `sub-${socket.index}`, cursor: params.after ?? "0" } });
      const from = Number(params.after ?? "0");
      // a resume replays from one earlier than asked: the client must drop what it already has
      const lines = log.filter((line) => (line.e as { seq: number }).seq > (socket.index === 0 ? from : from - 1));
      const limit = socket.index === 0 && dropAfter !== null ? dropAfter : lines.length;
      for (const line of lines.slice(0, limit)) {
        socket.send({ sub: `sub-${socket.index}`, cursor: String((line.e as { seq: number }).seq), event: line });
      }
      if (limit < lines.length) {
        socket.drop();
      }
    }
  });
  const sdk = createClient({ baseUrl: "http://host.test", token: "tok-9", WebSocket: net.WebSocket, reconnect: FAST, heartbeatMs: 0 });
  return { sdk, net, subscribes };
}

const seqs = async (stream: AsyncIterable<{ e: unknown }>): Promise<number[]> => {
  const got: number[] = [];
  for await (const line of stream) {
    got.push((line.e as { seq: number }).seq);
  }
  return got;
};

describe("turns.follow", () => {
  const log = [feedLine(1), feedLine(2), feedLine(3), feedLine(4), feedLine(5), feedEnd(6)];

  test("authenticates with auth.hello (the token is not in the URL), delivers every line, and feed.end closes the stream", async () => {
    const { sdk, net } = feedServer(log);
    expect(await seqs(sdk.turns.follow({ sessionId: "s1", turnId: "t1" }))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(net.sockets[0]!.url).toBe(`ws://host.test${WS_PATH}`);
    expect(net.sockets[0]!.protocols).toBe(WS_SUBPROTOCOL);
    expect(net.sockets[0]!.server.received[0]).toMatchObject({ ctl: "auth.hello", token: "tok-9", protocol: { min: 1, max: 1 } });
  });

  test("a dropped socket reconnects and resumes from the last cursor: no gap, no duplicate", async () => {
    const { sdk, net, subscribes } = feedServer(log, 3);
    expect(await seqs(sdk.turns.follow({ sessionId: "s1", turnId: "t1" }))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(net.sockets).toHaveLength(2);
    expect(subscribes.map((params) => params.after)).toEqual([undefined, "3"]);
  });

  test("the case of the event is the feed's own (verbatim)", async () => {
    const { sdk } = feedServer(log);
    const first = (await sdk.turns.follow({ sessionId: "s1", turnId: "t1" }).next()).value!;
    expect(first.e).toMatchObject({ turnId: "t1" });
  });

  test("leaving the loop unsubscribes and closes the socket", async () => {
    const { sdk, net } = feedServer(log);
    for await (const _line of sdk.turns.follow({ sessionId: "s1", turnId: "t1" })) {
      break;
    }
    await tick();
    expect(net.sockets[0]!.server.received.some((frame) => frame.ctl === "unsubscribe" && frame.sub === "sub-0")).toBe(true);
  });

  test("an abort signal ends the stream", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        socket.send({ id: frame.id, result: { sub: "sub-0", cursor: "0" } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST });
    const controller = new AbortController();
    const stream = sdk.turns.follow({ sessionId: "s1", turnId: "t1" }, { signal: controller.signal });
    const next = stream.next();
    await tick();
    controller.abort();
    expect(await next).toEqual({ done: true, value: undefined });
  });
});

describe("subscription failures", () => {
  test("an error answer to the subscribe is thrown with its code and is not retried", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        socket.send({ id: frame.id, error: { code: "turn_not_found", message: "no turn", details: null } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST });
    const error = await sdk.turns.follow({ sessionId: "s1", turnId: "t9" }).next().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({ code: "turn_not_found" });
    expect(net.sockets).toHaveLength(1);
  });

  test("auth.error is thrown as the server's error and is not retried", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send({ ctl: "auth.error", error: { code: "unauthenticated", message: "bad token", details: null } });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "bad", WebSocket: net.WebSocket, reconnect: FAST });
    expect(await sdk.turns.follow({ sessionId: "s1", turnId: "t1" }).next().catch((caught: AgentError) => caught.code)).toBe("unauthenticated");
    expect(net.sockets).toHaveLength(1);
  });

  test("a server that never comes back fails with network_error after maxAttempts", async () => {
    const net = fakeWebSocket((socket) => socket.drop());
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: { ...FAST, maxAttempts: 2 }, helloTimeoutMs: 50 });
    expect(await sdk.turns.follow({ sessionId: "s1", turnId: "t1" }).next().catch((caught: AgentError) => caught.code)).toBe("network_error");
    expect(net.sockets).toHaveLength(3);
  });

  test("lagged: the stream subscribes again from the cursor the server names", async () => {
    const afters: unknown[] = [];
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        const after = (frame.params as { after?: string }).after;
        afters.push(after);
        socket.send({ id: frame.id, result: { sub: `sub-${afters.length}`, cursor: "0" } });
        if (after === undefined) {
          socket.send({ ctl: "closed", sub: "sub-1", reason: "lagged", cursor: "7" });
        } else {
          socket.send({ sub: "sub-2", cursor: "8", event: feedEnd(8) });
        }
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST });
    expect(await seqs(sdk.turns.follow({ sessionId: "s1", turnId: "t1" }))).toEqual([8]);
    expect(afters).toEqual([undefined, "7"]);
  });

  test("a silent server is dropped by the heartbeat and the stream resumes on a new connection", async () => {
    const afters: unknown[] = [];
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        afters.push((frame.params as { after?: string }).after);
        socket.send({ id: frame.id, result: { sub: `sub-${socket.index}`, cursor: "0" } });
        if (socket.index === 0) {
          socket.send({ sub: "sub-0", cursor: "1", event: feedLine(1) });
        } else {
          socket.send({ sub: "sub-1", cursor: "2", event: feedEnd(2) });
        }
      } else if (frame.ctl === "ping" && socket.index > 0) {
        socket.send({ ctl: "pong", t: frame.t });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST, heartbeatMs: 10 });
    expect(await seqs(sdk.turns.follow({ sessionId: "s1", turnId: "t1" }))).toEqual([1, 2]);
    expect(afters).toEqual([undefined, "1"]);
  });
});

describe("other subscriptions", () => {
  test("sessions.watch gives camelCase events and a replayed notification is not lost without a numeric cursor", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "sessions.watch") {
        socket.send({ id: frame.id, result: { sub: "w1", cursor: "c0" } });
        socket.send({ sub: "w1", cursor: "c1", event: { change: "created", session: { id: "s1", session_type: "chat" } } });
        socket.send({ sub: "w1", cursor: "c2", event: { change: "deleted", session: { id: "s1" } } });
        socket.send({ ctl: "closed", sub: "w1", reason: "ended" });
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, reconnect: FAST });
    const got: unknown[] = [];
    for await (const event of sdk.sessions.watch()) {
      got.push(event);
    }
    expect(got).toEqual([{ change: "created", session: { id: "s1", sessionType: "chat" } }, { change: "deleted", session: { id: "s1" } }]);
  });
});
