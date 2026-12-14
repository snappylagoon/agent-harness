import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { localTransport } from "@agent-harness/api";
import { AgentError, createClient, createLocalClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";
import { ERROR_TABLE, ErrorEnvelope, HARNESS_PREFIX, METHODS, METHOD_LIST, SCOPE_TABLE, toWire } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";

import { CASES } from "./Cases";
import type { Case } from "./Cases";
import { PEOPLE, cleanup, onlyToken, settle, startWorld, tokenOf, wireParams } from "./World";
import type { Who, World } from "./World";

// The conformance suite: one real server, every method of the catalogue driven through the SDK (over REST and in process), each result
// checked against the method's own schema; then the refusals, the scopes, the tenants, the idempotency key, the sockets and the resume.
// Run: `bun test tests/conformance --reporter=verbose > log 2>&1` (a line per test, with its time).

let world: World;
const started = Date.now();
beforeAll(async () => {
  world = await startWorld();
  console.log(`conformance: server up on ${world.url} after ${Math.round((Date.now() - started) / 1000)} s`);
}, 60_000);
afterAll(cleanup);

/** A line of progress per case, with the seconds since the server came up (the log of a run shows where it is). */
async function step<T>(label: string, work: () => Promise<T>): Promise<T> {
  const began = performance.now();
  try {
    return await work();
  } finally {
    console.log(`conformance: ${label} ${Math.round(performance.now() - began)} ms (at ${Math.round((Date.now() - started) / 1000)} s)`);
  }
}

const def = (method: string): MethodDef => (METHODS as unknown as Record<string, MethodDef>)[method]!;

type Outcome = { readonly wire?: unknown; readonly lines?: unknown[]; readonly error?: AgentError; readonly bytes?: number };

const fits = (method: string, value: unknown): string[] => {
  const checked = def(method).result.safeParse(value);
  return checked.success ? [] : checked.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

/** The call as the SDK makes it, and the wire answer under it. */
type Callable = { call(method: string, ...args: unknown[]): Promise<unknown> };

async function drive(sdk: AgentClient, c: Case, params: Record<string, unknown>, tap: { data?: unknown }): Promise<Outcome> {
  const client = sdk as unknown as Callable;
  try {
    if (c.body !== undefined) {
      await client.call(c.method, params, c.body, { contentType: "text/plain" });
      return { wire: tap.data };
    }
    const result = await client.call(c.method, params);
    if (def(c.method).rest?.response === "binary") {
      return { bytes: (await (result as { bytes(): Promise<Uint8Array> }).bytes()).byteLength };
    }
    if (def(c.method).rest?.response === "ndjson") {
      const lines: unknown[] = [];
      for await (const line of result as AsyncIterable<unknown>) {
        lines.push(line);
      }
      return { lines };
    }
    return { wire: tap.data };
  } catch (error) {
    if (error instanceof AgentError) {
      return { error };
    }
    throw error;
  }
}

async function overRest(c: Case): Promise<Outcome> {
  const tap: { data?: unknown } = {};
  const spy = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const response = await fetch(url, init);
    if ((response.headers.get("content-type") ?? "").includes("application/json")) {
      tap.data = ((await response.clone().json()) as { data?: unknown }).data;
    }
    return response;
  };
  const client = createClient({ baseUrl: world.url, token: tokenOf(c.as ?? "ann"), fetch: spy as never });
  const params = await c.params(world, world.rest(c.as ?? "ann"));
  return await drive(client, c, params, tap);
}

async function inProcess(c: Case): Promise<Outcome> {
  const tap: { data?: unknown } = {};
  const who: Who = c.as ?? "ann";
  const transport = localTransport(world.running.server.dispatch, { caller: PEOPLE[who], tenant: "default", scopes: ["*"], tokenId: null });
  const dispatch = async (request: Parameters<typeof transport.dispatch>[0]): Promise<unknown> => {
    const out = await transport.dispatch(request);
    tap.data = out;
    return out;
  };
  const client = createLocalClient(dispatch as never, { subscribe: transport.subscribe as never });
  const params = await c.params(world, world.rest(who));
  return await drive(client, c, params, tap);
}

function expectOutcome(c: Case, outcome: Outcome, rest: boolean): void {
  if (c.error !== undefined) {
    expect(outcome.error?.code, `${c.method} should be refused ${c.error}`).toBe(c.error);
    if (rest) {
      expect(outcome.error!.status).toBe(ERROR_TABLE[c.error]!.status);
    }
    return;
  }
  expect(outcome.error?.message, `${c.method} failed with ${outcome.error?.code}`).toBeUndefined();
  if (outcome.lines !== undefined) {
    expect(outcome.lines.length).toBeGreaterThan(0);
    for (const line of outcome.lines) {
      expect(fits(c.method, line)).toEqual([]);
    }
  } else if (outcome.bytes !== undefined) {
    expect(outcome.bytes).toBeGreaterThan(0);
  } else {
    expect(fits(c.method, outcome.wire)).toEqual([]);
  }
}

const requestMethods = METHOD_LIST.filter((method) => method.stream === undefined).map((method) => method.method);

test("the table has a case for every method that is not a subscription", () => {
  expect(CASES.map((entry) => entry.method).sort()).toEqual([...requestMethods].sort());
});

// `host.drain` is one way: the host refuses every new turn after it. It is driven last (the describe at the end of the file), never in the loops below.
const DRAIN = "host.drain";
const beforeDrain = (entry: Case): boolean => entry.method !== DRAIN;

describe("every method over REST, as the SDK calls it", () => {
  // a socket-only request (`terminals.input`, `terminals.ack`) has no REST route: it is driven below, over the socket
  for (const c of CASES.filter((entry) => beforeDrain(entry) && def(entry.method).transport !== "ws")) {
    test(c.method, () => step(`rest ${c.method}`, async () => expectOutcome(c, await overRest(c), true)), 30_000);
  }
});

describe("every method in process, over the dispatcher", () => {
  for (const c of CASES.filter(beforeDrain)) {
    test(c.method, () => step(`in process ${c.method}`, async () => expectOutcome(c, await inProcess(c), false)), 30_000);
  }
});

describe("the methods that are also WebSocket requests", () => {
  for (const c of CASES.filter((entry) => beforeDrain(entry) && def(entry.method).transport !== "rest")) {
    test(c.method, async () => {
      const frames = await world.socket(c.as ?? "ann");
      const params = await c.params(world, world.rest(c.as ?? "ann"));
      frames.send({ id: 1, method: c.method, params: wireParams(c.method, params) });
      const frame = await frames.next(15_000);
      frames.socket.close();
      if (c.error !== undefined) {
        expect(frame).toMatchObject({ id: 1, error: { code: c.error } });
      } else {
        expect((frame as { error?: unknown }).error, JSON.stringify(frame)).toBeUndefined();
        expect(fits(c.method, frame.result)).toEqual([]);
      }
    }, 30_000);
  }

  test("a REST-only method is not a socket method", async () => {
    const frames = await world.socket("ann");
    frames.send({ id: 2, method: "sessions.get", params: { session_id: world.ids.session } });
    expect(await frames.next()).toMatchObject({ id: 2, error: { code: "method_not_allowed" } });
    frames.socket.close();
  });
});

describe("the error envelope: one refusal per domain", () => {
  const gone = "00000000-0000-4000-8000-000000000001";
  const refusals: readonly (readonly [domain: string, verb: string, path: string, body: unknown, code: string])[] = [
    ["sessions", "GET", `${HARNESS_PREFIX}/sessions/${gone}`, undefined, "session_not_found"],
    ["turns", "GET", `${HARNESS_PREFIX}/sessions/${"SESSION"}/turns/${gone}`, undefined, "turn_not_found"],
    ["approvals", "POST", `${HARNESS_PREFIX}/sessions/${"SESSION"}/approvals/approve:x/answer`, { approved: true }, "ask_not_found"],
    ["files", "GET", `${HARNESS_PREFIX}/files/${gone}`, undefined, "file_not_found"],
    ["search", "POST", `${HARNESS_PREFIX}/sessions/${gone}/history/read`, { scopes: ["turn_full"] }, "session_not_found"],
    ["memory", "GET", `${HARNESS_PREFIX}/memory/facts/${gone}`, undefined, "memory_not_found"],
    ["models", "GET", `${HARNESS_PREFIX}/models/nope%3Anone`, undefined, "unknown_provider"],
    ["config", "POST", `${HARNESS_PREFIX}/config/explain`, { key: "not.a.key" }, "unknown_setting"],
    ["traces", "GET", `${HARNESS_PREFIX}/sessions/${"SESSION"}/turns/${gone}/trace`, undefined, "turn_not_found"],
    ["jobs", "GET", `${HARNESS_PREFIX}/jobs/j_000000000000`, undefined, "job_not_found"],
    ["admin", "POST", `${HARNESS_PREFIX}/admin/drain`, {}, "forbidden_scope"],
  ];
  for (const [domain, verb, path, body, code] of refusals) {
    test(`${domain}: ${code}`, async () => {
      const token = domain === "admin" ? onlyToken("sessions:read") : tokenOf("ann");
      const response = await fetch(`${world.url}${path.replace("SESSION", world.ids.session)}`, {
        method: verb,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const envelope = ErrorEnvelope.parse(await response.json());
      expect(envelope.error.code).toBe(code);
      expect(response.status).toBe(ERROR_TABLE[code]!.status ?? 500);
    });
  }

  test("no token: unauthenticated, and a token nobody issued too", async () => {
    for (const authorization of [undefined, "Bearer agha_nobody"]) {
      const response = await fetch(`${world.url}${HARNESS_PREFIX}/sessions`, { headers: authorization === undefined ? {} : { Authorization: authorization } });
      expect(response.status).toBe(401);
      expect(ErrorEnvelope.parse(await response.json()).error.code).toBe("unauthenticated");
    }
  });
});

describe("a token only narrows: one scope family at a time", () => {
  // `models:call` is the blanket scope of the model API (`/api/v1/ai`, tests/api/V1Auth.test.ts), not of a harness method
  const scopes = [...new Set(SCOPE_TABLE.map((row) => row.scope))].filter((scope) => scope !== "public" && scope !== "*" && METHOD_LIST.some((method) => method.scope === scope));
  const firstOf = (scope: string): string => METHOD_LIST.find((method) => method.scope === scope && method.stream === undefined)?.method ?? METHOD_LIST.find((method) => method.scope === scope)!.method;
  const call = async (token: string, method: string): Promise<{ status: number; code: string | undefined }> => {
    const route = def(method).rest;
    if (route === undefined) {
      return { status: 0, code: undefined };
    }
    const path = route.route.replace(/\{[a-z_]+\}/g, "x");
    const response = await fetch(`${world.url}${path}`, { method: route.verb, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(route.verb === "GET" || route.verb === "DELETE" ? {} : { body: "{}" }) });
    return { status: response.status, code: ((await response.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
  };
  for (const scope of scopes) {
    test(`${scope}: its own method is not refused for scope, another family's is`, async () => {
      const own = firstOf(scope);
      const other = firstOf(scope === "sessions:read" ? "jobs:read" : "sessions:read");
      if (def(own).rest !== undefined) {
        expect((await call(onlyToken(scope), own)).code).not.toBe("forbidden_scope");
      }
      expect(await call(onlyToken(scope), other)).toMatchObject({ status: 403, code: "forbidden_scope" });
    });
  }
});

describe("another caller sees nothing of ann's", () => {
  const others: readonly Who[] = ["bob"];
  for (const who of others) {
    test(`${who}: lists, reads and searches find nothing`, async () => {
      const client = world.rest(who);
      expect((await client.sessions.list({})).items.map((item) => item.id)).not.toContain(world.ids.session);
      for (const attempt of [
        () => client.sessions.get({ sessionId: world.ids.session }),
        () => client.turns.get({ sessionId: world.ids.session, turnId: world.ids.turn }),
        () => client.files.get({ fileId: world.ids.file }),
        () => client.memory.facts.get({ memoryId: world.ids.fact }),
      ]) {
        await expect(attempt()).rejects.toMatchObject({ status: 404 });
      }
      expect((await client.history.search({ pattern: "Hello", mode: "grep" })).hits).toEqual([]);
      expect((await client.memory.search({ text: "pelicans", mode: "keyword" })).hits).toEqual([]);
    });
  }
});

describe("a token of another tenant", () => {
  test("is refused before reading or creating resources on the fixed Host", async () => {
    const carol = world.rest("carol");
    for (const attempt of [
      () => carol.sessions.create({ title: "elsewhere" }),
      () => carol.sessions.list({}),
      () => carol.sessions.get({ sessionId: world.ids.session }),
      () => carol.history.search({ pattern: "Hello", mode: "grep" }),
      () => carol.memory.search({ text: "pelicans", mode: "keyword" }),
    ]) await expect(attempt()).rejects.toMatchObject({ code: "forbidden_scope", status: 403 });
  });
});

describe("idempotency", () => {
  test("a key seen before answers the same session (200, created false); another caller's use of it is refused", async () => {
    const key = `idem-${crypto.randomUUID()}`;
    const ann = world.rest("ann");
    const first = await ann.sessions.create({ title: "once", idempotencyKey: key });
    const again = await ann.sessions.create({ title: "once", idempotencyKey: key });
    expect([first.created, again.created, again.session.id]).toEqual([true, false, first.session.id]);
    await expect(world.rest("bob").sessions.create({ title: "once", idempotencyKey: key })).rejects.toMatchObject({ code: "idempotency_key_taken", status: 409 });
  });

  test("turns.start with a key answers the same request and starts no second turn", async () => {
    const ann = world.rest("ann");
    const { session } = await ann.sessions.create({ title: "keyed" });
    const key = `turn-${crypto.randomUUID()}`;
    const first = await ann.turns.start({ sessionId: session.id, message: "once only", idempotencyKey: key });
    const again = await ann.turns.start({ sessionId: session.id, message: "once only", idempotencyKey: key });
    expect([first.created, again.created, again.request.id]).toEqual([true, false, first.request.id]);
    await settle(ann, session.id, first.turn!.id);
    expect((await ann.turns.list({ sessionId: session.id })).items).toHaveLength(1);
  });
});

describe("turns.follow", () => {
  test("a follow from the start sees every event once and ends with feed.end", async () => {
    const seqs = await settle(world.rest("ann"), world.ids.session, world.ids.turn);
    expect(seqs).toEqual(world.ids.seqs);
    expect(seqs.length).toBeGreaterThan(4);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  for (const transport of ["rest", "in process"] as const) {
    test(`resumes after a cursor, ${transport}: no gap, no repeat`, async () => {
      const client = transport === "rest" ? world.rest("ann") : world.local("ann");
      const cut = world.ids.seqs[2]!;
      const seen: number[] = [];
      let last: unknown;
      for await (const event of client.turns.follow({ sessionId: world.ids.session, turnId: world.ids.turn, after: String(cut) })) {
        const { kind, seq } = (event as { e: { kind: string; seq: number } }).e;
        if (kind !== "feed.end") {
          seen.push(seq);
        }
        last = event;
      }
      expect(seen).toEqual(world.ids.seqs.filter((seq) => seq > cut));
      expect((last as { e: { kind: string } }).e.kind).toBe("feed.end");
    });
  }

  test("the feed is the summary: no prompt body", async () => {
    const kinds = new Map<string, unknown>();
    for await (const event of world.rest("ann").turns.follow({ sessionId: world.ids.session, turnId: world.ids.turn })) {
      const e = (event as { e: { kind: string; context?: unknown } }).e;
      kinds.set(e.kind, e.context);
    }
    expect(kinds.get("model.requested")).toBeUndefined();
  });

  test("another person is refused before any event", async () => {
    const stream = world.rest("bob").turns.follow({ sessionId: world.ids.session, turnId: world.ids.turn });
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("the watches", () => {
  const until = async <T>(done: () => Promise<T | null>, ms = 8000): Promise<T> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = await done();
      if (found !== null) {
        return found;
      }
      if (Date.now() > deadline) {
        throw new Error("STALE: the change never arrived");
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  /** Events of a stream, read in the background into a list. */
  const collect = (stream: AsyncIterable<unknown>): { events: unknown[]; stop: () => Promise<void> } => {
    const events: unknown[] = [];
    const reading = (async () => {
      try {
        for await (const event of stream) {
          events.push(event);
        }
      } catch {
        // a closed stream
      }
    })();
    return { events, stop: async () => { await (stream as unknown as { close(): Promise<void> }).close(); await reading; } };
  };

  const wireOf = (method: string, event: unknown): { success: boolean } => def(method).stream!.event.safeParse(toWire(def(method).stream!.event, event));

  test("sessions.watch: a session created is told to its owner, in the schema's shape, and to nobody else", async () => {
    const watching = { ann: collect(world.rest("ann").sessions.watch({})), bob: collect(world.rest("bob").sessions.watch({})), carol: collect(world.rest("carol").sessions.watch({})) };
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { session } = await world.rest("ann").sessions.create({ title: "watched" });
    const told = await until(async () => watching.ann.events.find((event) => (event as { session: { id: string } }).session.id === session.id) ?? null);
    expect(wireOf("sessions.watch", told).success).toBe(true);
    expect(told).toMatchObject({ change: "created" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const other of [watching.bob, watching.carol]) {
      expect(other.events.filter((event) => (event as { session: { id: string } }).session.id === session.id)).toEqual([]);
    }
    const before = Date.now();
    await Promise.all(Object.values(watching).map((entry) => entry.stop()));
    expect(Date.now() - before).toBeLessThan(2000);
  });

  test("memory.watch: a fact added is told, and another person cannot watch the session", async () => {
    const ann = world.rest("ann");
    const watching = collect(ann.memory.watch({ sessionId: world.ids.session }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { memory } = await ann.memory.facts.add({ sessionId: world.ids.session, kind: "preference", statement: "Ann keeps owls" });
    const told = await until(async () => watching.events.find((event) => (event as { memoryIds: string[] }).memoryIds.includes(memory.id)) ?? null);
    expect(wireOf("memory.watch", told).success).toBe(true);
    expect(told).toMatchObject({ action: "added", sessionId: world.ids.session });
    await watching.stop();
    await expect(world.rest("bob").memory.watch({ sessionId: world.ids.session })[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("jobs.watch and approvals.watch open for the owner, are refused to another person, and end when closed", async () => {
    const ann = world.rest("ann");
    for (const stream of [ann.jobs.watch({ sessionId: world.ids.session }), ann.approvals.watch({ sessionId: world.ids.session }), ann.host.events({}), ann.presence.watch({ sessionId: world.ids.session })]) {
      const reading = collect(stream);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await reading.stop();
    }
    const bob = world.rest("bob");
    await expect(bob.jobs.watch({ sessionId: world.ids.session })[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
    await expect(bob.approvals.watch({ sessionId: world.ids.session })[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
    await expect(bob.presence.watch({ sessionId: world.ids.session })[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("the traces are one line per line", () => {
  test("traces.turn.read answers application/x-ndjson", async () => {
    const response = await fetch(`${world.url}${HARNESS_PREFIX}/sessions/${world.ids.session}/turns/${world.ids.turn}/trace/lines`, { headers: { Authorization: `Bearer ${tokenOf("ann")}`, Accept: "application/x-ndjson" } });
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const lines = (await response.text()).trim().split("\n");
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(def("traces.turn.read").result.safeParse(JSON.parse(line)).success).toBe(true);
    }
  });
});

// last: after this the host refuses new turns (`shutting_down`), so nothing that starts a turn may run after it
describe("host.drain, last", () => {
  const drain = CASES.find((entry) => entry.method === DRAIN)!;
  test("over REST", () => step(`rest ${DRAIN}`, async () => expectOutcome(drain, await overRest(drain), true)), 30_000);
  test("in process", () => step(`in process ${DRAIN}`, async () => expectOutcome(drain, await inProcess(drain), false)), 30_000);
});
