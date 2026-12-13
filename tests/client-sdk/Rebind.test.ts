import { expect, test } from "bun:test";

import { WS_PATH } from "@agent-harness/protocol";
import { createClient, createEndpointRef } from "@agent-harness/client-sdk/index";

import { authOk, fakeWebSocket, tick } from "./Stubs";

// A live subscription follows a moved endpoint: the next connection uses the new url and token, and resumes after the last cursor.

const A = { baseUrl: "http://a.test", token: "token-a" };
const B = { baseUrl: "https://b.test/prefix", token: "token-b" };

test("a subscription live on endpoint A reconnects to B with B's token and resumes after its last cursor", async () => {
  const afters: unknown[] = [];
  const net = fakeWebSocket((socket, frame) => {
    if (frame.ctl === "auth.hello") {
      socket.send(authOk());
    } else if (frame.method === "events.subscribe") {
      afters.push((frame.params as Record<string, unknown>).after);
      const sub = `sub-${socket.index}`;
      socket.send({ id: frame.id, result: { sub, cursor: "0" } });
      if (socket.index === 0) {
        queueMicrotask(() => socket.send({ sub, cursor: "1", event: { n: 1 } }));
      } else {
        // the new server replays the event the client already has, then sends a new one
        queueMicrotask(() => {
          socket.send({ sub, cursor: "1", event: { n: 1 } });
          socket.send({ sub, cursor: "2", event: { n: 2 } });
        });
      }
    }
  });
  const ref = createEndpointRef(A);
  const sdk = createClient({ endpoint: ref, WebSocket: net.WebSocket, reconnect: { initialMs: 1, maxMs: 2, jitter: 0 }, heartbeatMs: 0 });
  const stream = (sdk as unknown as { call(method: string, params: unknown, options: unknown): AsyncIterableIterator<Record<string, unknown>> & { close(): Promise<void> } }).call("events.subscribe", { types: ["session.**"] }, {});
  const got: unknown[] = [];
  got.push((await stream.next()).value);
  ref.set(B);
  got.push((await stream.next()).value);
  await tick();
  await stream.close();
  await sdk.close();

  expect(net.sockets.map((socket) => socket.url)).toEqual([`ws://a.test${WS_PATH}`, `wss://b.test/prefix${WS_PATH}`]);
  expect(net.sockets.map((socket) => socket.server.received.find((frame) => frame.ctl === "auth.hello")?.token)).toEqual(["token-a", "token-b"]);
  expect(afters).toEqual([undefined, "1"]);
  expect(got).toEqual([{ n: 1 }, { n: 2 }]);
});
