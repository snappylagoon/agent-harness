import { describe, expect, test } from "bun:test";

import type { SubscribeInput } from "@agent-harness/api/Dispatcher";
import { paramNames } from "@agent-harness/api/Encode";
import { handleSse } from "@agent-harness/api/SseStream";
import type { SseDeps } from "@agent-harness/api/SseStream";
import { createStreamTickets } from "@agent-harness/api/StreamTickets";
import type { StreamItem } from "@agent-harness/api/Streams";
import { SSE_OPEN_COMMENT, SSE_PING_SECONDS, STREAM_TICKET_TTL_SECONDS, sseRoutes } from "@agent-harness/protocol";

import { ANN } from "./Support";

// The generic SSE adaptor over EVERY stream method of the catalogue, driven by a scripted subscription (no host, no sockets).

const ROUTES = sseRoutes();
const fill = (route: string): string => route.replace(/\{[a-z_]+\}/g, "p1");

type Timer = { callback: () => void; ms: number };
type Setup = { deps: SseDeps; seen: SubscribeInput[]; timers: Timer[]; stale: { value: boolean } };

/** A server with a scripted subscription: `items` are yielded, then the stream hangs (until aborted) or ends. */
function setup(items: StreamItem[], options: { hang?: boolean; sse?: SseDeps["sse"] } = {}): Setup {
  const seen: SubscribeInput[] = [];
  const timers: Timer[] = [];
  const stale = { value: false };
  const deps: SseDeps = {
    host: {
      authenticate: async () =>
        stale.value ? { ok: false, code: "invalid_token" } : { ok: true, caller: ANN, tenant: "default", scopes: ["*"], tokenId: null, limits: null },
    } as never,
    dispatch: {
      subscribe: async (input: SubscribeInput) => {
        seen.push(input);
        async function* events(): AsyncGenerator<StreamItem, void, undefined> {
          yield* items;
          if (options.hang === true) await new Promise((resolve) => input.signal?.addEventListener("abort", resolve));
        }
        const after = (input.params as { after?: string }).after;
        return { cursor: after ?? "0", events: events() };
      },
    } as never,
    options: { jsonBytes: 1024, uploadBytes: 1024, corsOrigins: [] },
    closing: () => false,
    peer: () => null,
    tickets: createStreamTickets(),
    sse: { timers: { setInterval: (callback, ms) => timers.push({ callback, ms }), clearInterval: () => undefined }, ...options.sse },
  };
  return { deps, seen, timers, stale };
}

const get = (setupped: Setup, path: string, headers: Record<string, string> = { Authorization: "Bearer good" }) =>
  handleSse(new Request(`http://x${path}`, { headers }), setupped.deps) as Promise<Response>;

/** Read frames until `text` has appeared (or the stream ends). */
async function readUntil(response: Response, text: string): Promise<string> {
  const reader = response.body!.getReader();
  let all = "";
  const deadline = Date.now() + 3000;
  while (!all.includes(text) && Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    all += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return all;
}

const item = (cursor: string, event: unknown, extra: Partial<StreamItem> = {}): StreamItem => ({ cursor, event, ...extra });

describe("SSE streams, every stream method", () => {
  test("each stream method has a GET route and a ticket route", () => {
    expect(ROUTES.length).toBeGreaterThan(0);
    for (const { method, route, ticketRoute } of ROUTES) {
      expect(route.startsWith("/api/v1/"), method.method).toBe(true);
      expect(ticketRoute, method.method).toBe(`${route}/ticket`);
    }
  });

  test.each(ROUTES.map((r) => [r.method.method, r] as const))("%s: resume, id, event name, closed", async (_name, { method, route }) => {
    const hasAfter = paramNames(method.params).includes("after");
    for (const [query, headers, expected] of [
      ["?after=7", { Authorization: "Bearer good" }, "7"],
      ["", { Authorization: "Bearer good", "Last-Event-ID": "9" }, "9"],
    ] as const) {
      const s = setup([item("8", { kind: "thing" }, { end: true })]);
      const response = await get(s, `${fill(route)}${query}`, headers);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const text = await readUntil(response, "closed");
      expect(text.startsWith("retry: 3000\n\n")).toBe(true);
      expect(text).toContain('id: 8\nevent: thing\ndata: {"kind":"thing"}\n\n');
      expect(text).toContain('event: closed\ndata: {"reason":"ended"}');
      if (hasAfter) expect((s.seen[0]!.params as { after?: string }).after).toBe(expected);
    }
  });

  test.each(ROUTES.map((r) => [r.method.method, r] as const))("%s: gap, heartbeat, access_lost", async (_name, { route }) => {
    const gap = setup([item("5", { kind: "gap", floor: 1, head: 9 })], { hang: true });
    expect(await readUntil(await get(gap, fill(route)), "event: gap")).toContain('id: 5\nevent: gap\ndata: {"kind":"gap","floor":1,"head":9}');

    const quiet = setup([], { hang: true });
    const response = await get(quiet, fill(route));
    const ping = quiet.timers.find((t) => t.ms === SSE_PING_SECONDS * 1000)!;
    ping.callback();
    expect(await readUntil(response, ": ping")).toContain(": ping\n\n");

    const lost = setup([], { hang: true });
    const lostResponse = await get(lost, fill(route));
    lost.stale.value = true;
    lost.timers.find((t) => t.ms === 60_000)!.callback();
    const text = await readUntil(lostResponse, "access_lost");
    expect(text).toContain('event: closed\ndata: {"reason":"access_lost"}');
    expect(lost.seen[0]!.signal?.aborted).toBe(true);
  });

  test("a reader that stays behind is closed with lagged and its cursor", async () => {
    const s = setup([], { hang: true, sse: { highWaterBytes: 1, lagSeconds: 0.05 } });
    const response = await get(s, fill(ROUTES[0]!.route));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await readUntil(response, "lagged")).toContain('event: closed\ndata: {"reason":"lagged","cursor":"0"}');
  });
});

describe("browser access from another origin", () => {
  const ORIGIN = "http://localhost:1420";
  const route = fill(ROUTES[0]!.route);
  const listed = (): Setup => {
    const s = setup([], { hang: true });
    (s.deps.options as { corsOrigins: readonly string[] }).corsOrigins = [ORIGIN];
    return s;
  };
  const ask = (s: Setup, method: string, path: string, origin: string) => handleSse(new Request(`http://x${path}`, { method, headers: { Origin: origin, Authorization: "Bearer good" } }), s.deps) as Promise<Response>;

  test.each([
    ["the stream route", "GET", route],
    ["the ticket route", "POST", `${route}/ticket`],
  ])("the preflight of %s answers 204 for a listed origin only", async (_name, _verb, path) => {
    const s = listed();
    const yes = await ask(s, "OPTIONS", path, ORIGIN);
    expect([yes.status, yes.headers.get("Access-Control-Allow-Origin")]).toEqual([204, ORIGIN]);
    expect((await ask(s, "OPTIONS", path, "http://evil.example")).headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("the stream carries the origin header and opens at once, before any timer fires", async () => {
    const s = listed();
    const response = await ask(s, "GET", route, ORIGIN);
    expect([response.headers.get("Access-Control-Allow-Origin"), response.headers.get("Content-Type")]).toEqual([ORIGIN, "text/event-stream; charset=utf-8"]);
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first.endsWith(SSE_OPEN_COMMENT)).toBe(true);
    await reader.cancel();
  });
});

describe("stream tickets", () => {
  test("single use, bound to the method, expiring", () => {
    let now = 1_000_000;
    const tickets = createStreamTickets({ now: () => now });
    const caller = { caller: ANN, tenant: "default", scopes: ["*"] };
    const issue = (method: string) => tickets.issue({ method, params: { after: "3", plugin: "p" }, caller, token: "good" }).ticket;
    const a = issue("events.subscribe");
    expect(tickets.consume(a, "events.subscribe")?.params).toEqual({ plugin: "p" });
    expect(tickets.consume(a, "events.subscribe")).toBeNull();
    expect(tickets.consume(issue("events.subscribe"), "jobs.watch")).toBeNull();
    const old = issue("events.subscribe");
    now += (STREAM_TICKET_TTL_SECONDS + 1) * 1000;
    expect(tickets.consume(old, "events.subscribe")).toBeNull();
  });

  test("POST the ticket route, then GET with ?ticket= once and no Authorization", async () => {
    const s = setup([item("1", { kind: "x" }, { end: true })]);
    const { route, ticketRoute } = ROUTES[0]!;
    const issued = await handleSse(new Request(`http://x${fill(ticketRoute)}`, { method: "POST", headers: { Authorization: "Bearer good" } }), s.deps);
    const { ticket } = (await issued!.json()).data as { ticket: string };
    const first = await get(s, `${fill(route)}?ticket=${ticket}`, {});
    expect(first.status).toBe(200);
    expect(await readUntil(first, "closed")).toContain("event: x");
    const second = await get(s, `${fill(route)}?ticket=${ticket}`, {});
    expect(second.status).toBe(401);
    expect((await get(s, `${fill(route)}`, {})).status).toBe(401);
  });
});
