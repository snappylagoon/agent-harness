import { describe, expect, test } from "bun:test";

import { AgentError, createClient } from "@agent-harness/client-sdk/index";
import { RUN_START, runStep } from "@agent-harness/client-sdk/RunPhase";
import type { RunEvent, RunPhase } from "@agent-harness/client-sdk/RunPhase";

import { authOk, tick, fakeWebSocket } from "./Stubs";

const network = new AgentError({ code: "network_error", message: "down" });
const denied = new AgentError({ code: "unauthenticated", message: "no" });
const config = { maxAttempts: 2, retryable: (error: AgentError) => error.code === "network_error" };
const step = (phase: RunPhase, event: RunEvent): RunPhase => runStep(phase, event, config);
const drop = (useful: boolean): RunEvent => ({ kind: "outcome", outcome: { kind: "drop", error: network }, useful });

describe("runStep: phase x event", () => {
  const connecting = { kind: "connecting", attempt: 1 } as const;
  const subscribed = { kind: "subscribed", attempt: 1 } as const;
  const backoff = { kind: "backoff", attempt: 1 } as const;
  const done = { kind: "ended", reason: { kind: "done" } } as const;

  test.each([
    ["connecting + subscribed", connecting, { kind: "subscribed" }, subscribed],
    ["connecting + slept", connecting, { kind: "slept" }, connecting],
    ["connecting + stop", connecting, { kind: "stop" }, { kind: "ended", reason: { kind: "stopped" } }],
    ["connecting + ended", connecting, { kind: "outcome", outcome: { kind: "ended" }, useful: false }, done],
    ["connecting + lagged", connecting, { kind: "outcome", outcome: { kind: "lagged" }, useful: false }, connecting],
    ["subscribed + lagged, useful", subscribed, { kind: "outcome", outcome: { kind: "lagged" }, useful: true }, { kind: "connecting", attempt: 0 }],
    ["subscribed + fail", subscribed, { kind: "outcome", outcome: { kind: "fail", error: denied }, useful: true }, { kind: "ended", reason: { kind: "failed", error: denied } }],
    ["subscribed + stopped", subscribed, { kind: "outcome", outcome: { kind: "stopped" }, useful: false }, { kind: "ended", reason: { kind: "stopped" } }],
    ["subscribed + drop, not useful", subscribed, drop(false), { kind: "backoff", attempt: 2 }],
    ["subscribed + drop, useful resets", subscribed, drop(true), { kind: "backoff", attempt: 1 }],
    ["subscribed + drop at the limit", { kind: "subscribed", attempt: 2 }, drop(false), { kind: "ended", reason: { kind: "failed", error: network } }],
    ["subscribed + drop at the limit, useful", { kind: "subscribed", attempt: 2 }, drop(true), { kind: "backoff", attempt: 1 }],
    ["subscribed + non-retryable drop", subscribed, { kind: "outcome", outcome: { kind: "drop", error: denied }, useful: true }, { kind: "ended", reason: { kind: "failed", error: denied } }],
    ["subscribed + slept is ignored", subscribed, { kind: "slept" }, subscribed],
    ["backoff + slept", backoff, { kind: "slept" }, connecting],
    ["backoff + stop", backoff, { kind: "stop" }, { kind: "ended", reason: { kind: "stopped" } }],
    ["backoff + subscribed is ignored", backoff, { kind: "subscribed" }, backoff],
    ["backoff + outcome is ignored", backoff, drop(false), backoff],
    ["ended + stop", done, { kind: "stop" }, done],
    ["ended + slept", done, { kind: "slept" }, done],
    ["ended + drop", done, drop(false), done],
  ] as [string, RunPhase, RunEvent, RunPhase][])("%s", (_name, from, event, to) => {
    expect(step(from, event)).toEqual(to);
  });

  test("the start phase is connecting with no attempts", () => {
    expect(RUN_START).toEqual({ kind: "connecting", attempt: 0 });
  });
});

describe("a server that accepts the subscribe and then drops every socket", () => {
  test("ends with the retry-limit error after maxAttempts (the counter is not reset by an answered subscribe)", async () => {
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        socket.send({ id: frame.id, result: { sub: `sub-${socket.index}`, cursor: "0" } });
        queueMicrotask(() => socket.drop());
      }
    });
    const sdk = createClient({
      baseUrl: "http://host.test",
      token: "t",
      WebSocket: net.WebSocket,
      heartbeatMs: 0,
      reconnect: { initialMs: 1, maxMs: 2, jitter: 0, maxAttempts: 3 },
    });
    const error = await Promise.race([
      sdk.turns.follow({ sessionId: "s1", turnId: "t1" }).next().catch((caught: unknown) => caught),
      tick(3000).then(() => "STALE: the run kept retrying"),
    ]);
    expect(error).toBeInstanceOf(AgentError);
    expect(error).toMatchObject({ code: "network_error" });
    // the first connection plus maxAttempts retries
    expect(net.sockets).toHaveLength(4);
  });

  test("a connection that delivered an event resets the counter", async () => {
    let connections = 0;
    const net = fakeWebSocket((socket, frame) => {
      if (frame.ctl === "auth.hello") {
        socket.send(authOk());
      } else if (frame.method === "turns.follow") {
        connections++;
        socket.send({ id: frame.id, result: { sub: `sub-${socket.index}`, cursor: "0" } });
        socket.send({ sub: `sub-${socket.index}`, cursor: String(connections), event: { v: 1, c: "observe", e: { kind: "model.delta", seq: connections } } });
        queueMicrotask(() => socket.drop());
      }
    });
    const sdk = createClient({ baseUrl: "http://host.test", token: "t", WebSocket: net.WebSocket, heartbeatMs: 0, reconnect: { initialMs: 1, maxMs: 2, jitter: 0, maxAttempts: 1 } });
    const stream = sdk.turns.follow({ sessionId: "s1", turnId: "t1" });
    for (let seen = 0; seen < 4; seen++) {
      expect((await stream.next()).done).toBe(false);
    }
    await stream.return?.();
    expect(connections).toBeGreaterThanOrEqual(4);
  });
});
