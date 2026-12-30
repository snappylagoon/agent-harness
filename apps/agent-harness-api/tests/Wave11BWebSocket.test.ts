import { expect, test } from "bun:test";
import type { IHost } from "@agent-harness/host";
import type { Dispatcher, Subscription } from "../src/Dispatcher";
import { DEFAULT_WS_OPTIONS, createWebSocketHandlers } from "../src/Ws";

function fixture(subscribe: Dispatcher["subscribe"]) {
  const dispatch = Object.assign(async () => ({ ok: true, status: 200, data: {} }), { subscribe, unbound: () => [] }) as Dispatcher;
  const handlers = createWebSocketHandlers({ host: { removePresence: () => {} } as unknown as IHost, dispatch, options: DEFAULT_WS_OPTIONS, closing: () => false });
  const frames: any[] = [];
  const socket = {
    data: handlers.newData(), remoteAddress: "fixture", send: (text: string) => { frames.push(JSON.parse(text)); return 1; },
    close: () => {}, getBufferedAmount: () => 0,
  };
  socket.data.conn = { kind: "authenticated", caller: { caller: { id: "reader", kind: "user" } as never, tenant: "one", scopes: ["sessions:read"] }, token: "fixture" };
  const message = (frame: unknown) => handlers.websocket.message(socket as never, JSON.stringify(frame));
  const cleanup = () => handlers.websocket.close(socket as never);
  return { socket, frames, message, cleanup };
}

test("cancel reaches pending subscription setup and cleans up its late iterator", async () => {
  let signal!: AbortSignal;
  let complete!: (value: Subscription) => void;
  let returned = 0;
  const fx = fixture(async (input) => { signal = input.signal!; return new Promise((resolve) => { complete = resolve; }); });
  try {
    const pending = fx.message({ id: 1, method: "sessions.watch", params: {} });
    await fx.message({ ctl: "cancel", id: 1 });
    expect(signal.aborted).toBe(true);
    expect(fx.socket.data.subs.size).toBe(0);
    complete({ cursor: "0", events: { return: async () => { returned++; return { done: true, value: undefined }; } } as never });
    await pending;
    expect(returned).toBe(1);
    expect(fx.frames).toEqual([]);
    expect(fx.socket.data.inflight.size).toBe(0);
  } finally { fx.cleanup(); }
});

test("disconnect aborts pending requests and removes owned resources", async () => {
  let signal!: AbortSignal;
  const fx = fixture(async (input) => {
    signal = input.signal!;
    return await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
  });
  const pending = fx.message({ id: "setup", method: "sessions.watch", params: {} });
  fx.cleanup();
  await pending;
  expect(signal.aborted).toBe(true);
  expect(fx.socket.data.inflight.size).toBe(0);
  expect(fx.socket.data.subs.size).toBe(0);
  expect(fx.socket.data.timers).toEqual([]);
  expect(fx.frames).toEqual([]);
});

test("malformed cancellation is rejected before touching a request", async () => {
  const fx = fixture(async () => { throw new Error("must not subscribe"); });
  await fx.message({ ctl: "cancel", id: {} });
  expect(fx.socket.data.conn.kind).toBe("closing");
  fx.cleanup();
});

test("cancel still owns an admitted subscription when its response crosses cancellation", async () => {
  let signal!: AbortSignal;
  const fx = fixture(async (input) => {
    signal = input.signal!;
    return { cursor: "0", events: (async function* () {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    })() };
  });
  try {
    await fx.message({ id: 1, method: "sessions.watch", params: {} });
    expect(fx.frames[0]).toMatchObject({ id: 1, result: { sub: expect.any(String) } });
    expect(fx.socket.data.inflight.size).toBe(0);
    await fx.message({ ctl: "cancel", id: 1 });
    expect(signal.aborted).toBe(true);
    expect(fx.socket.data.subs.size).toBe(0);
    expect(fx.socket.data.subscriptionRequests.size).toBe(0);
  } finally { fx.cleanup(); }
});
