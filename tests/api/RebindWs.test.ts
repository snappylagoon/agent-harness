import { afterAll, beforeAll, expect, test } from "bun:test";

import { WS_PATH } from "@agent-harness/protocol";
import { createClient, createEndpointRef } from "@agent-harness/client-sdk/index";
import { EventType } from "@agent-harness/event-bus";

import { cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// Two real servers on different ports with different tokens: a client on A with an EndpointRef follows the ref to B for REST and for an
// events.subscribe stream. B is a fresh server, so the stream resumes against it (the SDK reconnects; whether B answers with a gap is its business).

const TOKEN_A = "agha_ann_secret";
const TOKEN_B = "agha_bob_secret";
const FAST = { initialMs: 1, maxMs: 5, jitter: 0 };

let a: Running;
let b: Running;

beforeAll(async () => {
  a = await startServer();
  b = await startServer();
}, 60_000);
afterAll(cleanup);

test("after A stops and the ref is set to B, REST and the event stream reach B with B's token", async () => {
  const hellos: string[] = [];
  const Base = globalThis.WebSocket as unknown as new (url: string, protocols?: string | string[]) => any;
  class Spy extends Base {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      const send = this.send.bind(this);
      this.send = (data: string) => {
        const frame = JSON.parse(data);
        if (frame.ctl === "auth.hello") {
          hellos.push(`${url} ${frame.token}`);
        }
        send(data);
      };
    }
  }
  const ref = createEndpointRef({ baseUrl: a.url, token: TOKEN_A });
  const sdk = createClient({ endpoint: ref, WebSocket: Spy as never, reconnect: FAST, heartbeatMs: 0 });
  const stream = (sdk as any).call("events.subscribe", { types: ["session.**"] }, {}) as AsyncIterableIterator<any> & { close(): Promise<void> };
  try {
    await sdk.sessions.list({});
    await a.server.stop();
    ref.set({ baseUrl: b.url, token: TOKEN_B });

    // a REST call reaches B (a session made on B is listed)
    const created = (await b.host.createSession({ caller: { id: "bob" } as never })).session.id;
    const listed = await sdk.sessions.list({});
    expect(JSON.stringify(listed)).toContain(created);

    // the stream is connected to B: a session created on B arrives (made again until the resubscribe is in, as events before it are not replayed)
    let seen = false;
    const reading = (async () => {
      for await (const item of stream) {
        if (JSON.stringify(item).includes(EventType.SessionCreated)) {
          seen = true;
          return;
        }
      }
    })();
    const limit = Date.now() + 15_000;
    while (!seen && Date.now() < limit) {
      await b.host.createSession({ caller: { id: "bob" } as never });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    void reading;
    expect(seen).toBe(true);
    expect(hellos.at(-1)).toBe(`${b.url.replace(/^http/, "ws")}${WS_PATH} ${TOKEN_B}`);
  } finally {
    await stream.close().catch(() => undefined);
    await sdk.close();
  }
}, 40_000);
