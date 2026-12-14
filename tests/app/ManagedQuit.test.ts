import { expect, test } from "bun:test";
import { deferred } from "@agent-harness/core/Async";
import { createClient, createEndpointRef } from "@agent-harness/client-sdk";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { connectWithManagedQuit } from "@agent-harness/app/native/ManagedQuit";

function fixture() {
  const ready = deferred<Connection | Error>();
  const order: string[] = [];
  let request!: () => Promise<void>;
  let refuse = false;
  const connection: Connection = { mode: "tauri", label: "test", client: createClient({ endpoint: createEndpointRef({ baseUrl: "http://127.0.0.1:12345", token: "synthetic" }) }), async dispose() { order.push("dispose"); } };
  const ports = {
    connect: () => { order.push("connect"); return ready.promise.then(value => { if (value instanceof Error) throw value; return value; }); },
    async listen(handler: () => Promise<void>) { order.push("listen"); request = handler; return () => { order.push("unlisten"); }; },
    async quit() { order.push("quit"); if (refuse) throw Error("cleanup_unconfirmed"); },
    beforeDispose() { order.push("flush"); },
  };
  return { ready, order, connection, ports, request: () => request(), refuse: (value: boolean) => { refuse = value; } };
}

test.each(["initialization", "immediate_ack"] as const)("quit during %s waits for the actual connection before shutdown", async timing => {
  const f = fixture();
  let early: Promise<void> | undefined;
  if (timing === "immediate_ack") { const connect = f.ports.connect; f.ports.connect = () => { const pending = connect(); early = f.request(); return pending; }; }
  const opening = connectWithManagedQuit(f.ports);
  await Promise.resolve();
  early ??= f.request();
  expect(f.order).toEqual(["listen", "connect"]);
  f.ready.resolve(f.connection);
  await opening;
  await early;
  expect(f.order).toEqual(["listen", "connect", "flush", "dispose", "quit", "unlisten"]);
});

test("duplicate quit joins one shutdown and successful teardown removes its listener", async () => {
  const f = fixture(), opening = connectWithManagedQuit(f.ports);
  await Promise.resolve();
  const first = f.request(), second = f.request();
  expect(first).toBe(second);
  f.ready.resolve(f.connection); await opening; await first;
  await f.request();
  expect(f.order.filter(value => value === "quit")).toHaveLength(1);
  expect(f.order.filter(value => value === "unlisten")).toHaveLength(1);
});

test("failed startup removes its listener and cannot report a successful quit", async () => {
  const f = fixture(), opening = connectWithManagedQuit(f.ports);
  await Promise.resolve();
  const early = f.request();
  const checks = Promise.allSettled([opening, early]);
  f.ready.resolve(Error("startup_refused"));
  expect((await checks).map(result => result.status === "rejected" ? result.reason.message : "unexpected_success")).toEqual(["startup_refused", "startup_refused"]);
  expect(f.order).toEqual(["listen", "connect", "unlisten"]);
});

test("native cleanup refusal remains rejected and retains the listener for an explicit retry", async () => {
  const f = fixture(), opening = connectWithManagedQuit(f.ports);
  f.ready.resolve(f.connection); await opening;
  f.refuse(true); await expect(f.request()).rejects.toThrow("cleanup_unconfirmed");
  expect(f.order).not.toContain("unlisten");
  f.refuse(false); await f.request();
  expect(f.order.filter(value => value === "quit")).toHaveLength(2);
  expect(f.order.at(-1)).toBe("unlisten");
});
