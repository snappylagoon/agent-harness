import { expect, test } from "bun:test";
import { METHODS } from "@agent-harness/protocol/transport";
import { SocketHub } from "../src/Socket";
import { authOk, fakeWebSocket, tick } from "../../../tests/client-sdk/Stubs";

const watch = METHODS["sessions.watch"];
const until = async (ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + 1000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("STALE: websocket fixture");
    await tick(1);
  }
};

test("closing while the token is pending cannot create a socket later", async () => {
  let token!: (value: string) => void;
  const stub = fakeWebSocket(() => {});
  const hub = new SocketHub({ url: "ws://fixture", token: () => new Promise((resolve) => { token = resolve; }), WebSocket: stub.WebSocket });
  const stream = hub.subscribe(watch, {}, {});
  const pending = stream.next();
  await hub.close();
  expect(await pending).toEqual({ done: true, value: undefined });
  token("fixture");
  await tick();
  expect(stub.sockets).toHaveLength(0);
});

test("cancel pending setup without stopping a sibling subscription", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send(authOk());
    else if (frame.method && frame.id === 1) socket.send({ id: 1, result: { sub: "keep", cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0 });
  const keep = hub.subscribe(watch, {}, {});
  try {
    await until(() => stub.sockets[0]?.server.received.some((frame) => frame.id === 1) === true);
    await tick();
    const abort = new AbortController();
    const cancel = hub.subscribe(watch, {}, { signal: abort.signal });
    await until(() => stub.sockets[0]!.server.received.some((frame) => frame.id === 2));
    abort.abort();
    expect(await cancel.next()).toEqual({ done: true, value: undefined });
    await until(() => stub.sockets[0]!.server.received.some((frame) => frame.ctl === "cancel" && frame.id === 2));
    const server = stub.sockets[0]!.server;
    server.send({ id: 2, result: { sub: "late", cursor: "0" } });
    server.send({ sub: "keep", cursor: "1", event: { change: "deleted", session: { id: "s" } } });
    expect(await keep.next()).toMatchObject({ done: false, value: { cursor: "1" } });
  } finally { await hub.close(); }
});

test("reconnect resumes after the received cursor and ignores a stale socket", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send(authOk());
    else if (frame.method) socket.send({ id: frame.id, result: { sub: `s${socket.index}`, cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0, reconnect: { initialMs: 1, maxMs: 1, jitter: 0 } });
  const stream = hub.subscribe(watch, {}, {});
  try {
    await until(() => stub.sockets[0]?.server.received.some((frame) => frame.method) === true);
    await tick();
    stub.sockets[0]!.server.send({ sub: "s0", cursor: "7", event: {} });
    expect(await stream.next()).toMatchObject({ value: { cursor: "7" } });
    stub.sockets[0]!.server.drop();
    await until(() => stub.sockets[1]?.server.received.some((frame) => frame.method) === true);
    expect(stub.sockets[1]!.server.received.find((frame) => frame.method)?.params).toEqual({ after: "7" });
    await tick();
    stub.sockets[0]!.server.send({ sub: "s1", cursor: "99", event: {} });
    stub.sockets[1]!.server.send({ sub: "s1", cursor: "8", event: {} });
    expect(await stream.next()).toMatchObject({ value: { cursor: "8" } });
  } finally { await hub.close(); }
});

test("access loss discards queued events and reports the terminal error", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send(authOk());
    else if (frame.method) socket.send({ id: frame.id, result: { sub: "s", cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0 });
  const stream = hub.subscribe(watch, {}, {});
  try {
    await until(() => stub.sockets[0]?.server.received.some((frame) => frame.method) === true);
    await tick();
    stub.sockets[0]!.server.send({ sub: "s", cursor: "1", event: {} });
    stub.sockets[0]!.server.send({ ctl: "closed", sub: "s", reason: "access_lost", error: { code: "forbidden_scope", message: "revoked", details: null } });
    await tick();
    expect(await stream.next().catch((error) => error)).toMatchObject({ code: "forbidden_scope" });
  } finally { await hub.close(); }
});

test("endpoint replacement fences an unauthenticated old socket", async () => {
  const stub = fakeWebSocket(() => {});
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0 });
  try {
    const old = hub.connect().catch((error) => error);
    await until(() => stub.sockets.length === 1);
    hub.dropLive();
    expect(await old).toMatchObject({ code: "network_error" });
    const current = hub.connect();
    await until(() => stub.sockets.length === 2);
    stub.sockets[0]!.server.send(authOk());
    stub.sockets[1]!.server.send(authOk());
    await current;
    const answer = hub.request("fixture", {});
    await until(() => stub.sockets[1]!.server.received.some((frame) => frame.method));
    const request = stub.sockets[1]!.server.received.find((frame) => frame.method)!;
    stub.sockets[1]!.server.send({ id: request.id, result: "current" });
    expect(await answer).toBe("current");
  } finally { await hub.close(); }
});

test("a malformed subscription answer becomes bad_response instead of a leaked listener", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send(authOk());
    else if (frame.method) socket.send({ id: frame.id, result: { cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0 });
  try {
    const stream = hub.subscribe(watch, {}, {});
    expect(await stream.next().catch((error) => error)).toMatchObject({ code: "bad_response" });
  } finally { await hub.close(); }
});

test("auth revocation on socket close also clears queued events without reconnect", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send(authOk());
    else if (frame.method) socket.send({ id: frame.id, result: { sub: "s", cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0 });
  const stream = hub.subscribe(watch, {}, {});
  try {
    await until(() => stub.sockets[0]?.server.received.some((frame) => frame.method) === true);
    await tick();
    stub.sockets[0]!.server.send({ sub: "s", cursor: "1", event: {} });
    await tick();
    stub.sockets[0]!.server.drop(4401);
    await tick();
    expect(await stream.next().catch((error) => error)).toMatchObject({ code: "unauthenticated" });
    expect(stub.sockets).toHaveLength(1);
  } finally { await hub.close(); }
});

test("reconnect refuses a different authenticated tenant on the same client", async () => {
  const stub = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") socket.send({ ...authOk(), tenant: socket.index === 0 ? "one" : "two" });
    else if (frame.method) socket.send({ id: frame.id, result: { sub: "s", cursor: "0" } });
  });
  const hub = new SocketHub({ url: "ws://fixture", token: async () => "fixture", WebSocket: stub.WebSocket, heartbeatMs: 0, reconnect: { initialMs: 1, maxMs: 1, jitter: 0 } });
  const stream = hub.subscribe(watch, {}, {});
  try {
    await until(() => stub.sockets[0]?.server.received.some((frame) => frame.method) === true);
    await tick();
    hub.dropLive();
    expect(await stream.next().catch((error) => error)).toMatchObject({ code: "forbidden_scope" });
    expect(stub.sockets).toHaveLength(2);
  } finally { await hub.close(); }
});
