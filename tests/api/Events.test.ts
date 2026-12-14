import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import type { StreamItem } from "@agent-harness/api/Streams";
import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { METHODS } from "@agent-harness/protocol";

import { ANN, BOB, Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// events.subscribe / events.read: the stored events by topic pattern, each caller's own view, the real seq as cursor, a gap below the floor.

let running: Running;
beforeAll(async () => {
  running = await startServer();
});
afterAll(cleanup);

const who = (caller: typeof ANN) => ({ caller, tenant: "default", scopes: ["*"] });
const bus = async (): Promise<Bus & { trimTo(floor: number): Promise<void> }> => (await running.host.bus()) as never;

const read = async (params: Record<string, unknown>, caller = ANN) => {
  const output = await running.server.dispatch({ method: "events.read", params, caller: who(caller) });
  if (!output.ok) {
    throw new Error(JSON.stringify(output.error));
  }
  return output.data as { events: { seq: number; type: string; data: Record<string, unknown> }[]; floor: number; head: number };
};

/** Items of `events.subscribe` until `done` accepts them (or 4 s pass). */
async function subscribe(params: Record<string, unknown>, done: (items: StreamItem[]) => boolean, caller = ANN): Promise<StreamItem[]> {
  const abort = new AbortController();
  const context = { host: running.host, caller: who(caller), signal: abort.signal } as unknown as CallContext;
  const items = HOST_STREAMS["events.subscribe"]!(context, params);
  const got: StreamItem[] = [];
  const timer = setTimeout(() => abort.abort(), 4000);
  try {
    while (!done(got)) {
      const next = await items.next();
      if (next.done === true) {
        break;
      }
      got.push(next.value);
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
    await items.return(undefined);
  }
  return got;
}

const sessionOf = async (caller = ANN): Promise<string> => (await running.host.createSession({ caller })).session.id;

describe("events.read", () => {
  test("pages in seq order with the floor and head, and `after` continues", async () => {
    const start = await (await bus()).head();
    await sessionOf();
    await sessionOf();
    await sessionOf();
    const first = await read({ types: ["session.created"], after: start, limit: 2 });
    expect(first.events.map((e) => e.type)).toEqual([EventType.SessionCreated, EventType.SessionCreated]);
    expect(first.head).toBeGreaterThanOrEqual(first.events[1]!.seq);
    const rest = await read({ types: ["session.created"], after: first.events[1]!.seq, limit: 2 });
    expect(rest.events).toHaveLength(1);
    expect(rest.events[0]!.seq).toBeGreaterThan(first.events[1]!.seq);
  });

  test.each([
    ["an exact type", ["session.created"], (type: string) => type === "session.created"],
    ["one word `*`", ["session.*"], (type: string) => /^session\.[a-z_]+$/.test(type)],
    ["the tail `**`", ["**"], () => true],
  ])("filter by pattern: %s", async (_name, types, accepts) => {
    await sessionOf();
    const page = await read({ types, after: 0, limit: 500 });
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.events.every((event) => accepts(event.type))).toBe(true);
  });

  test.each([
    ["no pattern", { types: [] }],
    ["a malformed pattern", { types: ["Session Created"] }],
    ["a limit over 500", { types: ["**"], limit: 501 }],
  ])("%s is invalid_params", async (_name, params) => {
    expect(await running.server.dispatch({ method: "events.read", params, caller: who(ANN) })).toMatchObject({ ok: false, error: { code: "invalid_params" } });
  });

  test("each caller sees only the events of the sessions they may view", async () => {
    const mine = await sessionOf(ANN);
    const theirs = await sessionOf(BOB);
    const ids = async (caller: typeof ANN) => (await read({ types: ["session.created"], after: 0, limit: 500 }, caller)).events.map((e) => e.data["session_id"]);
    const forAnn = await ids(ANN);
    expect(forAnn).toContain(mine);
    expect(forAnn).not.toContain(theirs);
    expect(await ids(BOB)).toContain(theirs);
    expect(await ids(BOB)).not.toContain(mine);
  });

  test("the scope events:read is needed (REST), and a token with it is let in", async () => {
    await sessionOf();
    expect((await call(running, "GET", "/api/v1/harness/events?types=session.created&limit=1", { token: "agha_reader_secret" })).json.error.code).toBe("forbidden_scope");
    const ok = await call(running, "GET", "/api/v1/harness/events?types=session.created&limit=1");
    expect(ok.status).toBe(200);
    expect(ok.json.data.events).toHaveLength(1);
    expect(METHODS["events.read"].scope).toBe("events:read");
  });
});

describe("events.subscribe", () => {
  test("`after` replays the missed events once, in order, with the seq as cursor, then goes live", async () => {
    const head = await (await bus()).head();
    const a = await sessionOf();
    const items = subscribe({ types: ["session.created"], after: String(head) }, (got) => got.length >= 2);
    const b = await sessionOf();
    const got = await items;
    expect(got.map((item) => (item.event as any).data.session_id)).toEqual([a, b]);
    const cursors = got.map((item) => Number(item.cursor));
    expect(cursors.every((cursor) => Number.isInteger(cursor) && cursor > head)).toBe(true);
    expect(cursors[0]).toBeLessThan(cursors[1]!);
    expect((got[0]!.event as any).seq).toBe(cursors[0]);
  });

  test("`after: \"0\"` (the head of an empty log) is the start of the log, not invalid_params", async () => {
    const items = subscribe({ types: ["session.created"], after: "0" }, (got) => got.length >= 1);
    expect(((await items)[0]!.event as any).seq).toBeGreaterThan(0);
  });

  test("without `after` only the later events arrive", async () => {
    await sessionOf();
    const items = subscribe({ types: ["session.created"] }, (got) => got.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fresh = await sessionOf();
    expect(((await items)[0]!.event as any).data.session_id).toBe(fresh);
  });

  test("the subscribe result carries the head as its cursor when there is no `after`", async () => {
    const head = await (await bus()).head();
    const started = await running.server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["**"] }, caller: who(ANN) });
    expect(started.cursor).toBe(String(head));
    await started.events.return(undefined);
    const resumed = await running.server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["**"], after: "1" }, caller: who(ANN) });
    expect(resumed.cursor).toBe("1");
    await resumed.events.return(undefined);
  });

  test("an `after` below the floor is one gap item first, then the events from the floor", async () => {
    await sessionOf();
    const head = await (await bus()).head();
    await (await bus()).trimTo(head);
    const got = await subscribe({ types: ["**"], after: "1" }, (items) => items.length >= 1);
    expect(got[0]!.event).toEqual({ kind: "gap", floor: head, head });
    expect(got[0]!.cursor).toBe(String(head));
  });

  test("another caller's session events are not delivered", async () => {
    const head = await (await bus()).head();
    const theirs = await sessionOf(BOB);
    const mine = await sessionOf(ANN);
    const got = await subscribe({ types: ["session.created"], after: String(head) }, (items) => items.length >= 1);
    expect(got.map((item) => (item.event as any).data.session_id)).toEqual([mine]);
    expect(got.map((item) => (item.event as any).data.session_id)).not.toContain(theirs);
  });
});

describe("a token revoked mid-stream", () => {
  test("closes an events.subscribe with closed{access_lost} and the socket with 4401", async () => {
    const revoked = new Set<string>();
    const auth = {
      authenticators: () => ["test"],
      async authenticate(credential: { token: string }) {
        return revoked.has(credential.token) ? { ok: false as const, code: "auth_invalid", message: "revoked" } : { ok: true as const, caller: ANN, tenant: "default", scopes: ["*"], tokenId: "ann", by: "test" };
      },
    };
    const own = await startServer({ auth: auth as never }, { ws: { revalidateSeconds: 0.2 } });
    const frames = await Frames.open(own.url);
    await frames.hello("t-live");
    frames.send({ id: 1, method: "events.subscribe", params: { types: ["**"] } });
    const sub = (await frames.next()).result.sub as string;
    revoked.add("t-live");
    const lost = await frames.until((frame) => frame.ctl === "closed");
    expect(lost.at(-1)).toMatchObject({ ctl: "closed", sub, reason: "access_lost" });
    expect(await frames.closedWith()).toBe(4401);
  });
});

describe("the scope of an event type", () => {
  const scoped = (scopes: string[]) => ({ caller: ANN, tenant: "default", scopes });
  const cases = [
    ["issue.*", ["events:read"], "issues:read"],
    ["session.created", ["events:read", "issues:read"], "sessions:read"],
    ["session.project_changed", ["events:read", "sessions:read"], "projects:read"],
    ["approval.asked", ["events:read", "sessions:read"], "approvals:read"],
    ["host.restarting", ["events:read"], null],
    ["self_edit.*", ["events:read"], "admin:operator"],
    ["**", ["events:read"], "browser:read"],
    ["**", ["*"], null],
    ["issue.*", ["events:read", "issues:read"], null],
  ] as const;

  test.each(cases)("a token without issues:read cannot subscribe to issue.*: %s with %j needs %s", async (pattern, scopes, missing) => {
    const refused = (): Promise<unknown> => (async () => { const items = HOST_STREAMS["events.subscribe"]!({ host: running.host, caller: scoped([...scopes]), signal: AbortSignal.abort() } as unknown as CallContext, { types: [pattern] }); return items.next(); })();
    const output = await running.server.dispatch({ method: "events.read", params: { types: [pattern], limit: 1 }, caller: scoped([...scopes]) });
    if (missing === null) {
      expect(output.ok).toBe(true);
      await expect(refused()).resolves.toBeDefined();
    } else {
      expect(output).toMatchObject({ ok: false, error: { code: "forbidden_scope", details: { required: missing } } });
      await expect(refused()).rejects.toMatchObject({ code: "forbidden_scope" });
    }
  });
});
