import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { createClient } from "@agent-harness/client-sdk/index";
import { EventType } from "@agent-harness/event-bus";
import { newSessionApprovalAsk, newSessionJob } from "@agent-harness/sessions";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult } from "@agent-harness/sessions/auth/Authenticator";

import { ANN, cleanup, finishedTurn, startServer } from "./Support";
import type { Running } from "./Support";

// Every watch and `events.subscribe` over a real WebSocket against the real server, through the SDK: live delivery with a real cursor, a socket
// dropped (after the first event and before any), a cursor below the floor (a gap that survives a resume), an aborted subscription, a bounded
// queue, a `lagged` close, a silent server, two clients on one API, a second process on the store and a revoked token. The faults are injected by
// a WebSocket subclass the SDK is given (`Tap`): it cuts a socket after n notifications, goes deaf to a server, or plays a frame.

let running: Running;
let active = 0;

beforeAll(async () => {
  running = await startServer({}, { ws: { heartbeatSeconds: 1, revalidateSeconds: 1 } });
  // the number of host streams that are open: what "subscribed" and "unsubscribed" mean server side (every watch is `host.changes` or `host.events`)
  const host = running.host as any;
  for (const name of ["changes", "events"]) {
    const original = host[name].bind(host);
    host[name] = (...args: unknown[]) => {
      const iterator = original(...args)[Symbol.asyncIterator]();
      let open = true;
      active++;
      const end = (): void => {
        if (open) {
          open = false;
          active--;
        }
      };
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: async () => {
          const result = await iterator.next().catch((error: unknown) => {
            end();
            throw error;
          });
          if (result.done === true) {
            end();
          }
          return result;
        },
        return: async (value?: unknown) => {
          end();
          return (await iterator.return?.(value)) ?? { done: true, value };
        },
      };
    };
  }
}, 30_000);
afterAll(cleanup);

const POSITIVE = /^[1-9][0-9]*$/;
const FAST = { initialMs: 1, maxMs: 5, jitter: 0 };

async function until(condition: () => boolean, what: string, ms = 5000): Promise<void> {
  const limit = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > limit) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const Base = globalThis.WebSocket as unknown as new (url: string, protocols?: string | string[]) => any;

/** The fault-injecting WebSocket the SDK is given. */
class Tap {
  readonly sockets: any[] = [];
  readonly frames: any[] = [];
  readonly closes: number[] = [];
  readonly deaf = new Set<number>();
  cut: { index: number; remaining: number } | null = null;
  readonly WebSocket: unknown;
  constructor() {
    const tap = this;
    this.WebSocket = class extends Base {
      readonly index: number;
      dead = false;
      handler: ((event: any) => void) | null = null;
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols);
        this.index = tap.sockets.length;
        tap.sockets.push(this);
        super.addEventListener("close", (event: any) => tap.closes.push(event.code));
      }
      addEventListener(type: string, listener: (event: any) => void, options?: unknown): void {
        if (type !== "message") {
          return super.addEventListener(type, listener, options);
        }
        this.handler = listener;
        super.addEventListener("message", (event: any) => {
          if (this.dead || tap.deaf.has(this.index)) {
            return;
          }
          const frame = JSON.parse(String(event.data));
          tap.frames.push(frame);
          listener(event);
          if (frame.sub !== undefined && frame.event !== undefined && tap.cut?.index === this.index && --tap.cut.remaining === 0) {
            this.dead = true;
            this.close();
          }
        });
      }
    };
  }
  /** Cut socket `index` after `n` notifications: the rest of what the server sent on it is never seen. */
  cutAfter(n: number, index = 0): void {
    this.cut = { index, remaining: n };
  }
  inject(index: number, frame: unknown): void {
    this.sockets[index].handler({ data: JSON.stringify(frame) });
  }
  get notifications(): number {
    return this.frames.filter((frame) => frame.sub !== undefined && frame.event !== undefined).length;
  }
}

type Stream = AsyncIterableIterator<any> & { cursor: string | null; close(): Promise<void> };

function client(tap: Tap, url = running.url, token = "agha_ann_secret", heartbeatMs = 0) {
  return createClient({ baseUrl: url, token, WebSocket: tap.WebSocket as never, reconnect: FAST, heartbeatMs });
}
const opened: Stream[] = [];
// every test ends with every stream closed and no host stream left open: the counts of the next test start from zero
afterEach(async () => {
  await Promise.all(opened.splice(0).map((stream) => stream.close().catch(() => undefined)));
  await until(() => active === 0, "streams left open server side");
});

const call = (sdk: unknown, method: string, params: Record<string, unknown>, options: Record<string, unknown> = {}): Stream => {
  const stream = (sdk as { call(method: string, params: unknown, options: unknown): Stream }).call(method, params, options);
  opened.push(stream);
  return stream;
};

/** The next item; an error when none comes (a test never waits for ever). */
async function next(stream: Stream, ms = 5000): Promise<any> {
  const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("STALE: no item arrived")), ms));
  const item = await Promise.race([stream.next(), timer]);
  if (item.done === true) {
    throw new Error("the stream ended");
  }
  return item.value;
}

type Fixture = { sessionId: string; turnId: string };
type Row = {
  readonly name: string;
  readonly method: string;
  readonly params: (fixture: Fixture) => Record<string, unknown>;
  /** One more change; the text each of its items must contain, one per item (a created session is two: created and updated). */
  readonly produce: (fixture: Fixture, n: number) => Promise<string[]>;
};

let counter = 0;
const rows: readonly Row[] = [
  { name: "sessions.watch", method: "sessions.watch", params: () => ({}), produce: async () => { const id = (await running.host.createSession({ caller: ANN })).session.id; return [id, id]; } },
  { name: "events.subscribe", method: "events.subscribe", params: () => ({ types: [EventType.SessionCreated] }), produce: async () => { const id = (await running.host.createSession({ caller: ANN })).session.id; return [id]; } },
  {
    name: "memory.watch",
    method: "memory.watch",
    params: ({ sessionId }) => ({ sessionId }),
    produce: async ({ sessionId }) => {
      const statement = `Ann keeps owl number ${++counter}`;
      const { memory } = await running.host.addMemory({ caller: ANN, sessionId, kind: "preference", statement });
      return [memory.id];
    },
  },
  {
    name: "jobs.watch",
    method: "jobs.watch",
    params: ({ sessionId }) => ({ sessionId }),
    produce: async ({ sessionId, turnId }) => {
      const job = newSessionJob({ sessionId, turnId, callId: `c${++counter}`, tool: "slow", startedAt: new Date() });
      await running.host.withEnv(async (env) => void (await env.uow.jobs.add(job)));
      return [job.id];
    },
  },
  {
    name: "approvals.watch",
    method: "approvals.watch",
    params: ({ sessionId }) => ({ sessionId }),
    produce: async ({ sessionId, turnId }) => {
      const ask = newSessionApprovalAsk({ askId: `ask${++counter}`, rootSessionId: sessionId, raisedSessionId: sessionId, raisedTurnId: turnId, path: [sessionId], tool: "write", createdAt: new Date() });
      await running.host.withEnv(async (env) => void (await env.uow.approvalAsks.add(ask)));
      return [ask.id];
    },
  },
  {
    name: "ui.watch",
    method: "ui.watch",
    params: () => ({}),
    produce: async () => {
      await (await running.host.bus()).publish({ type: EventType.UiPluginChanged, source: "host", subject: null, data: { plugin_id: "x", version: String(++counter) } });
      return [""];
    },
  },
];

/** A stream of `row` that is open server side, with the count of its `reconnected` calls. */
async function begin(row: Row, options: { cut?: number; params?: Record<string, unknown>; callOptions?: Record<string, unknown> } = {}) {
  const fixture = await finishedTurn(running.host);
  const tap = new Tap();
  if (options.cut !== undefined) {
    tap.cutAfter(options.cut);
  }
  const reconnects: (number | null)[] = [];
  const base = active;
  const stream = call(client(tap), row.method, { ...row.params(fixture), ...options.params }, { onReconnected: (info: { head: number | null }) => reconnects.push(info.head), ...options.callOptions });
  await until(() => active > base && tap.frames.some((frame) => frame.result?.sub !== undefined), `${row.name} subscribed`);
  const produce = async (n: number): Promise<string[]> => {
    const made: string[] = [];
    for (let index = 0; index < n; index++) {
      made.push(...(await row.produce(fixture, index)));
    }
    return made;
  };
  return { fixture, tap, stream, reconnects, produce, base };
}

/** `count` items, each holding the text its event was produced with, in order, with a positive cursor after every one. */
async function expectEvents(stream: Stream, expected: readonly string[]): Promise<void> {
  for (const text of expected) {
    const item = await next(stream);
    expect(JSON.stringify(item)).toContain(text);
    expect(stream.cursor).toMatch(POSITIVE);
  }
}

describe.each(rows)("$name over a real socket", (row) => {
  test("live: every event once, in order, with a positive cursor", async () => {
    const { stream, produce } = await begin(row);
    const made = await produce(3);
    await expectEvents(stream, made);
    await stream.close();
  });

  test.each([
    ["after the first event", 1],
    ["before any event", 0],
  ])("a socket dropped %s resumes: every event once, in order, one reconnected", async (_label, cut) => {
    const { stream, tap, produce, reconnects } = await begin(row, cut === 0 ? {} : { cut });
    if (cut === 0) {
      tap.sockets[0].close();
      await until(() => reconnects.length === 1, "resubscribed");
    }
    const made = await produce(4);
    await expectEvents(stream, made);
    expect(tap.sockets.length).toBe(2);
    await until(() => reconnects.length >= 1, "reconnected called");
    expect(reconnects).toHaveLength(1);
    await stream.close();
  });

  test("a cursor below the retention floor is one gap, it survives a resume, and the stream goes on after the head", async () => {
    await row.produce(await finishedTurn(running.host), 0);
    const bus = (await running.host.bus()) as any;
    await bus.trimTo(await bus.head());
    const { stream, tap, produce, reconnects } = await begin(row, { params: { after: "1" } });
    const gap = await next(stream);
    expect(gap.kind).toBe("gap");
    expect(typeof gap.floor + typeof gap.head).toBe("numbernumber");
    expect(stream.cursor).toBe(String(gap.head));
    tap.sockets[0].close();
    await until(() => reconnects.length === 1, "resubscribed");
    const [made] = await produce(1);
    const item = await next(stream);
    expect(item.kind).not.toBe("gap");
    expect(JSON.stringify(item)).toContain(made!);
    await stream.close();
  });

  test("an aborted signal unsubscribes server side", async () => {
    const abort = new AbortController();
    const { stream, base } = await begin(row, { callOptions: { signal: abort.signal } });
    abort.abort();
    await until(() => active === base, "the subscription count did not return");
    expect((await stream.next()).done).toBe(true);
  });
});

describe("turns.follow", () => {
  test("a socket cut after the first event resumes to the same feed, once, with a positive cursor", async () => {
    const { sessionId, turnId } = await finishedTurn(running.host);
    const follow = async (tap: Tap) => {
      const reconnects: unknown[] = [];
      const stream = call(client(tap), "turns.follow", { sessionId, turnId }, { onReconnected: () => reconnects.push(1) });
      const items: unknown[] = [];
      for await (const item of stream) {
        items.push(item);
        expect(stream.cursor).toMatch(POSITIVE);
      }
      return { items, reconnects };
    };
    const whole = await follow(new Tap());
    const tap = new Tap();
    tap.cutAfter(1);
    const cut = await follow(tap);
    expect(whole.items.length).toBeGreaterThan(3);
    expect(cut.items).toEqual(whole.items);
    expect(cut.reconnects).toHaveLength(1);
  });
});

describe("a subscriber that cannot keep up", () => {
  test.each(rows.slice(0, 2))("$name: a bounded queue becomes a gap and the newest event is not lost", async (row) => {
    const { stream, tap, produce } = await begin(row, { callOptions: { maxQueue: 2 } });
    const made = await produce(6);
    await until(() => tap.notifications >= made.length, "every notification");
    const got: any[] = [];
    for (let index = 0; index < 2; index++) {
      got.push(await next(stream));
    }
    expect(got.some((item) => item.kind === "gap")).toBe(true);
    expect(JSON.stringify(got.at(-1))).toContain(made.at(-1)!);
    await stream.close();
  });

  test("a server that closes the subscription as lagged is resumed after the cursor it names: nothing lost", async () => {
    const row = rows[0]!;
    const { stream, tap, produce, reconnects } = await begin(row);
    const first = await produce(2);
    await expectEvents(stream, first);
    const frame = tap.frames.findLast((one) => one.sub !== undefined && one.event !== undefined);
    tap.inject(0, { ctl: "closed", sub: frame.sub, reason: "lagged", cursor: frame.cursor });
    await until(() => reconnects.length === 1, "resubscribed after lagged");
    await expectEvents(stream, await produce(2));
    await stream.close();
  });
});

describe("a server that stops answering", () => {
  test("the SDK notices the silence, reconnects and resumes: the event comes once", async () => {
    const fixture = await finishedTurn(running.host);
    const tap = new Tap();
    const reconnects: unknown[] = [];
    const base = active;
    const stream = call(client(tap, running.url, "agha_ann_secret", 100), "sessions.watch", {}, { onReconnected: () => reconnects.push(1) });
    await until(() => active > base && tap.frames.some((frame) => frame.result?.sub !== undefined), "subscribed");
    tap.deaf.add(0);
    await until(() => reconnects.length === 1, "reconnected after the silence");
    const made = await rows[0]!.produce(fixture, 0);
    await expectEvents(stream, made);
    await stream.close();
  });
});

describe("several clients on one API", () => {
  test("a slow client and a dropped one see the same events in the same order", async () => {
    const row = rows[1]!;
    const fixture = await finishedTurn(running.host);
    const base = active;
    const slowTap = new Tap();
    const droppedTap = new Tap();
    droppedTap.cutAfter(2);
    const slow = call(client(slowTap), row.method, row.params(fixture));
    const dropped = call(client(droppedTap), row.method, row.params(fixture));
    await until(() => active >= base + 2, "both subscribed");
    const made: string[] = [];
    for (let index = 0; index < 6; index++) {
      made.push(...(await row.produce(fixture, index)));
    }
    await Bun.sleep(200);
    const read = async (stream: Stream) => {
      const seqs: number[] = [];
      for (const text of made) {
        const item = await next(stream);
        expect(JSON.stringify(item)).toContain(text);
        seqs.push(item.seq);
      }
      return seqs;
    };
    const fromDropped = await read(dropped);
    const fromSlow = await read(slow);
    expect(fromSlow).toEqual(fromDropped);
    expect([...fromSlow].sort((a, b) => a - b)).toEqual(fromSlow);
    expect(droppedTap.sockets.length).toBe(2);
    await Promise.all([slow.close(), dropped.close()]);
  });
});

describe("a second process on the store", () => {
  test("its writes reach an events.subscribe of this API in order", async () => {
    const own = await startServer();
    const tap = new Tap();
    const stream = call(client(tap, own.url), "events.subscribe", { types: ["session.**"] });
    await until(() => tap.frames.some((frame) => frame.result?.sub !== undefined), "subscribed");
    const child = Bun.spawn(["bun", join(import.meta.dir, "..", "host", "WatchWriter.ts"), `libsql:${own.dir.replaceAll("\\", "/")}/api.db`], { stdout: "pipe", stderr: "pipe" });
    try {
      const out = await new Response(child.stdout as ReadableStream).text();
      if (out.trim() === "") {
        throw new Error(`the writer printed nothing: ${await new Response(child.stderr as ReadableStream).text()}`);
      }
      const done = JSON.parse(out.trim().split("\n").pop()!) as { kept: string; gone: string };
      const heard: any[] = [];
      while (!heard.some((item) => item.type === EventType.SessionDeleted && JSON.stringify(item).includes(done.gone))) {
        heard.push(await next(stream, 15_000));
      }
      const types = heard.filter((item) => JSON.stringify(item).includes(done.kept)).map((item) => item.type);
      expect(types.slice(0, 2)).toEqual([EventType.SessionCreated, EventType.SessionUpdated]);
      expect(heard.map((item) => item.seq)).toEqual([...heard.map((item) => item.seq)].sort((a, b) => a - b));
    } finally {
      child.kill();
      await stream.close();
    }
  }, 30_000);
});

describe("a token that is revoked", () => {
  test("the stream ends with access_lost and the socket closes with 4401", async () => {
    const revoked = new Set<string>();
    const auth: IAuth = {
      authenticators: () => ["test"],
      async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
        return revoked.has(credential.token)
          ? { ok: false, code: "auth_invalid", message: "revoked" }
          : { ok: true, caller: ANN, tenant: "default", scopes: ["*"], tokenId: "ann", by: "test" };
      },
    };
    const own = await startServer({ auth }, { ws: { revalidateSeconds: 1 } });
    const tap = new Tap();
    const stream = call(client(tap, own.url, "tok"), "sessions.watch", {});
    await until(() => tap.frames.some((frame) => frame.ctl === "auth.ok"), "authenticated");
    await Bun.sleep(100);
    revoked.add("tok");
    await expect(next(stream, 8000)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(tap.frames.some((frame) => frame.ctl === "closed" && frame.reason === "access_lost")).toBe(true);
    await until(() => tap.closes.includes(4401), "the socket closed with 4401");
  }, 20_000);
});
