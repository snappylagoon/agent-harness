import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ANN, Frames, cleanup, finishedTurn, startServer } from "./Support";
import type { Running } from "./Support";

// The WebSocket over a real server: the first message authenticates, requests are answered, `turns.follow` replays from a cursor.

let running: Running;
beforeAll(async () => {
  running = await startServer({}, { ws: { authTimeoutSeconds: 1, heartbeatSeconds: 1 } });
});
afterAll(cleanup);

describe("auth.hello", () => {
  const table: readonly (readonly [label: string, token: string, protocol: { min: number; max: number }, code: string, closeCode: number])[] = [
    ["a token nobody issued", "agha_who_nope", { min: 1, max: 1 }, "unauthenticated", 4401],
    ["a protocol range with nothing in common", "agha_ann_secret", { min: 5, max: 6 }, "protocol_version_unsupported", 4406],
  ];
  test.each(table)("%s is refused and the socket closed", async (_label, token, protocol, code, closeCode) => {
    const frames = await Frames.open(running.url);
    expect(await frames.hello(token, protocol)).toMatchObject({ ctl: "auth.error", error: { code } });
    expect(await frames.closedWith()).toBe(closeCode);
  });

  test("a socket that says nothing is closed", async () => {
    const frames = await Frames.open(running.url);
    expect(await frames.closedWith()).toBe(4401);
  });

  test("the answer says who and what the server offers, then requests are answered", async () => {
    const frames = await Frames.open(running.url);
    const ok = await frames.hello("agha_ann_secret");
    expect(ok).toMatchObject({ ctl: "auth.ok", protocol: 1, caller: { id: "ann" }, tenant: "default", limits: { heartbeat_seconds: 1 } });
    frames.send({ id: 1, method: "turns.start", params: {} });
    expect(await frames.next()).toMatchObject({ id: 1, error: { code: "invalid_params" } });
    frames.send({ id: "b", method: "meta.whoami", params: {} });
    expect(await frames.next()).toMatchObject({ id: "b", error: { code: "method_not_allowed" } });
    frames.send({ ctl: "ping", t: 7 });
    expect(await frames.next()).toEqual({ ctl: "pong", t: 7 });
    frames.socket.close();
  });
});

describe("subscriptions", () => {
  test("a REST method is not a socket method, a scope is still checked", async () => {
    const frames = await Frames.open(running.url);
    await frames.hello("agha_reader_secret");
    const asked: readonly (readonly [string, string])[] = [
      ["sessions.create", "method_not_allowed"],
      ["host.events", "forbidden_scope"],
    ];
    for (const [index, [method, code]] of asked.entries()) {
      frames.send({ id: index, method, params: {} });
      expect(await frames.next()).toMatchObject({ id: index, error: { code } });
    }
    frames.socket.close();
  });

  test("turns.follow replays the feed, ends with feed.end and closed, and resumes after a cursor", async () => {
    const { sessionId, turnId } = await finishedTurn(running.host);
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "turns.follow", params: { session_id: sessionId, turn_id: turnId } });
    const all = await frames.until((frame) => frame.ctl === "closed");
    const [response, ...rest] = all;
    expect(response).toMatchObject({ id: 1, result: { cursor: "0" } });
    const sub = response.result.sub as string;
    const notifications = rest.filter((frame) => frame.sub === sub && frame.event !== undefined);
    expect(notifications.length).toBeGreaterThan(3);
    expect(notifications.at(-1).event.e.kind).toBe("feed.end");
    expect(rest.at(-1)).toEqual({ ctl: "closed", sub, reason: "ended" });
    const cursors = notifications.map((frame) => Number(frame.cursor));
    expect([...cursors].sort((a, b) => a - b)).toEqual(cursors);

    const from = notifications[2].cursor as string;
    frames.send({ id: 2, method: "turns.follow", params: { session_id: sessionId, turn_id: turnId, after: from } });
    const resumed = await frames.until((frame) => frame.ctl === "closed");
    const replayed = resumed.filter((frame) => frame.event !== undefined);
    expect(replayed.map((frame) => frame.cursor)).toEqual(notifications.slice(3).map((frame) => frame.cursor));
    expect(resumed[0]).toMatchObject({ id: 2, result: { cursor: from } });
    frames.socket.close();
  });

  test("sessions.watch pushes the seq of each event as its cursor, and an old cursor is refused", async () => {
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "sessions.watch", params: {} });
    const answer = await frames.next();
    expect(answer).toMatchObject({ id: 1, result: { cursor: "0" } });
    await running.host.createSession({ caller: ANN });
    const pushed = await frames.next();
    expect(pushed.sub).toBe(answer.result.sub);
    expect(pushed.cursor).toMatch(/^[1-9][0-9]*$/);
    frames.send({ id: 2, method: "sessions.watch", params: { after: "2025-01-01T00:00:00.000Z|ses_1" } });
    const refused = await frames.until((frame) => frame.id === 2);
    expect(refused.at(-1)).toMatchObject({ id: 2, error: { code: "invalid_params" } });
    frames.socket.close();
  });

  test("turns.follow of a turn that is not there is an error response, not a subscription", async () => {
    const { sessionId } = await finishedTurn(running.host);
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "turns.follow", params: { session_id: sessionId, turn_id: "nope" } });
    expect(await frames.next()).toMatchObject({ id: 1, error: { code: "turn_not_found" } });
    frames.send({ id: 2, method: "turns.follow", params: { session_id: sessionId, turn_id: "x", after: "abc" } });
    expect(await frames.next()).toMatchObject({ id: 2, error: { code: "invalid_params" } });
    frames.socket.close();
  });

  test("a subscriber that stops asking is told it is gone: unsubscribe", async () => {
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ops_secret");
    frames.send({ id: 1, method: "host.events", params: {} });
    const answer = await frames.next();
    frames.send({ ctl: "unsubscribe", sub: answer.result.sub });
    expect(await frames.next()).toEqual({ ctl: "unsubscribed", sub: answer.result.sub });
    frames.socket.close();
  });
});
