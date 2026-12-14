import { afterAll, expect, test } from "bun:test";
import { EventType, externalEventType } from "@agent-harness/event-bus";
import { HEADER_GENERATION_ID, V1Path } from "@agent-harness/api/v1/Paths";
import { Scope, SHUTDOWN_PATH } from "@agent-harness/protocol";
import type { ApiCaller } from "@agent-harness/api";
import type { IAuth, IAuthResult } from "@agent-harness/sessions/auth/Authenticator";
import { ANN, BOB, Frames, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

afterAll(cleanup);
const who = (tenant: string, caller = ANN): ApiCaller => ({ caller, tenant, scopes: [Scope.Any], tokenId: "synthetic" });

async function fixture(tenant = "default", primeMilliseconds = 5) {
  let current = who(tenant);
  const auth: IAuth = {
    authenticators: () => ["synthetic"],
    async authenticate(credential) {
      const row = credential.token === "foreign" ? who("foreign") : current;
      return { ...row, ok: true, by: "synthetic" } as IAuthResult;
    },
  };
  const running = await startServer({ tenant, auth }, { ws: { revalidateSeconds: 0.05, heartbeatSeconds: 60 }, dispatcher: { primeMilliseconds } });
  return { ...running, remap: (row: ApiCaller) => { current = row; } };
}

async function page(running: Running, after = 0) {
  const output = await running.server.dispatch({ method: "events.read", params: { types: ["**"], after, limit: 500 }, caller: who(running.host.tenant) });
  if (!output.ok) throw new Error(JSON.stringify(output.error));
  return (output.data as { events: { type: string; data: Record<string, unknown> }[] }).events;
}

test.each(["default", "primary"])("%s Host refuses same-id foreign credentials before direct/REST/subscription side effects", async (tenant) => {
  const running = await fixture(tenant);
  const own = who(tenant);
  const foreign = who("foreign");
  const created = await running.server.dispatch({ method: "sessions.create", params: {}, caller: own });
  expect(created.ok).toBe(true);
  const sessionId = (created as any).data.session.id;
  const bus = await running.host.bus();
  const head = await bus.head();
  for (const [method, params] of [
    ["sessions.get", { session_id: sessionId }],
    ["sessions.create", {}],
    ["sessions.delete", { session_id: sessionId }],
    ["events.read", { types: ["**"] }],
  ] as const) {
    expect(await running.server.dispatch({ method, params, caller: foreign })).toMatchObject({ ok: false, status: 403, error: { code: "forbidden_scope" } });
  }
  for (const method of ["events.subscribe", "sessions.watch", "host.events"]) {
    await expect(running.server.dispatch.subscribe({ method, params: { types: ["**"] }, caller: foreign })).rejects.toMatchObject({ code: "forbidden_scope" });
  }
  expect((await call(running, "GET", `/api/v1/harness/sessions/${sessionId}`, { token: "foreign" })).status).toBe(403);
  expect((await call(running, "POST", "/api/v1/harness/sessions", { token: "foreign", body: {} })).status).toBe(403);
  expect((await call(running, "POST", SHUTDOWN_PATH, { token: "foreign" })).status).toBe(403);
  expect(await bus.head()).toBe(head);
  expect(await running.server.dispatch({ method: "sessions.get", params: { session_id: sessionId }, caller: own })).toMatchObject({ ok: true });
  expect(await running.server.dispatch({ method: "meta.health", caller: foreign })).toMatchObject({ ok: true });
  expect((await call(running, "GET", `/api/v1/harness/sessions/${sessionId}`, { token: "matching" })).status).toBe(200);
});

test.each(["default", "primary"])("%s Host excludes same-owner foreign stored rows and live/replayed/deleted/sessionless events", async (tenant) => {
  const running = await fixture(tenant);
  const { host, server } = running;
  const own = who(tenant);
  const bus = await host.bus();
  const head = await bus.head();
  const mine = (await host.createSession({ caller: ANN })).session;
  const foreign = { ...mine, id: `${mine.id}-foreign`, tenant: "foreign", activeTimelineId: null };
  const other = { ...mine, id: `${mine.id}-other`, ownerId: BOB.id, activeTimelineId: null };
  await host.withEnv(async env => { await env.uow.sessions.add(foreign); await env.uow.sessions.add(other); });
  expect(await server.dispatch({ method: "sessions.get", params: { session_id: foreign.id }, caller: own })).toMatchObject({ ok: false, status: 404 });
  const listed = await server.dispatch({ method: "sessions.list", params: {}, caller: own });
  expect(JSON.stringify(listed)).not.toContain(foreign.id);
  expect((await page(running, head)).filter(e => e.type === EventType.SessionCreated).map(e => e.data["session_id"])).toEqual([mine.id]);

  const abort = new AbortController();
  const stream = await server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["**"], after: String(head) }, caller: own, signal: abort.signal });
  const watch = await server.dispatch.subscribe({ method: "sessions.watch", params: { after: String(await bus.head()) }, caller: own, signal: abort.signal });
  try {
    expect((await stream.events.next()).value).toMatchObject({ event: { data: { session_id: mine.id } } });
    await host.withEnv(async env => { await env.uow.sessions.delete(foreign.id); await env.uow.sessions.delete(other.id); await env.uow.sessions.delete(mine.id); });
    expect((await stream.events.next()).value).toMatchObject({ event: { type: EventType.SessionDeleted, data: { session_id: mine.id, tenant, owner_id: ANN.id } } });
    expect((await watch.events.next()).value).toMatchObject({ event: { change: "deleted", session: { id: mine.id } } });
  } finally { abort.abort(); await stream.events.return(undefined); await watch.events.return(undefined); }
  const liveAbort = new AbortController();
  const live = await server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["**"] }, caller: own, signal: liveAbort.signal });
  await bus.publish({ type: EventType.NotificationCreated, source: "synthetic", subject: "unknown", data: {} });
  await bus.publish({ type: EventType.NotificationCreated, source: "synthetic", subject: "foreign", data: { tenant: "foreign" } });
  await bus.publish({ type: externalEventType("synthetic"), source: "webhook:synthetic", subject: null, data: { tenant, marker: "untrusted" } });
  await bus.publish({ type: EventType.SessionDeleted, source: "synthetic", subject: mine.id, data: { session_id: mine.id } });
  await bus.publish({ type: EventType.NotificationCreated, source: "synthetic", subject: "mine", data: { tenant, marker: "mine" } });
  try {
    expect((await live.events.next()).value).toMatchObject({ event: { data: { marker: "mine" } } });
  } finally { liveAbort.abort(); await live.events.return(undefined); }
  const replay = await page(running, head);
  expect(replay.filter(e => e.type === EventType.SessionDeleted).map(e => e.data["session_id"])).toEqual([mine.id]);
  expect(replay.filter(e => e.type === EventType.NotificationCreated).map(e => e.data["marker"])).toEqual(["mine"]);
  expect(replay.some(e => e.type === externalEventType("synthetic"))).toBe(false);
});

test.each(["tenant", "caller", "scopes", "tokenId", "limits"] as const)("WS revalidation closes active subscriptions when %s changes", async (field) => {
  const running = await fixture();
  const frames = await Frames.open(running.url);
  try {
    expect(await frames.hello("matching")).toMatchObject({ ctl: "auth.ok" });
    frames.send({ id: 1, method: "events.subscribe", params: { types: ["**"] } });
    expect(await frames.next()).toMatchObject({ id: 1, result: { sub: expect.any(String) } });
    const changed = { ...who("default"), [field]: { tenant: "foreign", caller: BOB, scopes: [Scope.SessionsRead], tokenId: "new", limits: { requestsPerMinute: 1, maxOutputTokens: null, allowedModels: null, dailyUsd: null } }[field] };
    running.remap(changed);
    expect(await frames.next()).toMatchObject({ ctl: "closed", reason: "access_lost" });
    expect(await frames.closedWith()).toBe(4401);
  } finally { frames.socket.close(); }
});

test.each(["default", "primary"])("%s WS rejects foreign tenant at hello and matching tenant can make a request", async (tenant) => {
  const running = await fixture(tenant);
  const foreign = await Frames.open(running.url);
  try {
    expect(await foreign.hello("foreign")).toMatchObject({ ctl: "auth.error", error: { code: "forbidden_scope" } });
    expect(await foreign.closedWith()).toBe(4401);
  } finally { foreign.socket.close(); }
  const matching = await Frames.open(running.url);
  try {
    expect(await matching.hello("matching")).toMatchObject({ ctl: "auth.ok" });
    matching.send({ id: 1, method: "presence.set", params: { client_id: "synthetic", visible: false } });
    expect(await matching.next()).toMatchObject({ id: 1, result: expect.anything() });
  } finally { matching.socket.close(); }
});

test("the separate model API retains the authenticated foreign tenant context", async () => {
  const running = await fixture();
  const result = await call(running, "POST", V1Path.ChatCompletions, { token: "foreign", body: { model: "fake:scripted", messages: [{ role: "user", content: "synthetic" }] } });
  expect(result.status).toBe(200);
  expect(result.json.choices[0].message.content).toBe("hello from the fake");
  const generation = result.response.headers.get(HEADER_GENERATION_ID)!;
  expect((await call(running, "GET", `${V1Path.Generation}?id=${generation}`, { token: "foreign" })).status).toBe(200);
  expect((await call(running, "GET", `${V1Path.Generation}?id=${generation}`, { token: "matching" })).status).toBe(404);
});

test("WS revalidation closes when the Host tenant is remounted", async () => {
  const running = await fixture();
  const frames = await Frames.open(running.url);
  try {
    expect(await frames.hello("matching")).toMatchObject({ ctl: "auth.ok" });
    frames.send({ id: 1, method: "events.subscribe", params: { types: ["**"] } });
    expect(await frames.next()).toMatchObject({ id: 1, result: { sub: expect.any(String) } });
    await running.host.kernel.replace("host-tenant", { options: { tenant: "foreign" } });
    expect(running.host.tenant).toBe("foreign");
    expect(await frames.next()).toMatchObject({ ctl: "closed", reason: "access_lost" });
    expect(await frames.closedWith()).toBe(4401);
  } finally { frames.socket.close(); }
});

test("an unchanged credential survives periodic revalidation and delivers live events", async () => {
  const running = await fixture();
  const frames = await Frames.open(running.url);
  try {
    await frames.hello("matching");
    frames.send({ id: 1, method: "events.subscribe", params: { types: ["session.created"] } });
    const sub = (await frames.next()).result.sub;
    await Bun.sleep(125);
    const session = (await running.host.createSession({ caller: ANN })).session;
    expect(await frames.next()).toMatchObject({ sub, event: { data: { session_id: session.id } } });
  } finally { frames.socket.close(); }
});

test("direct subscriptions refuse delivery after the Host tenant changes", async () => {
  const running = await fixture();
  const abort = new AbortController();
  const stream = await running.server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["ui_plugin.**"] }, caller: who("default"), signal: abort.signal });
  try {
    await running.host.kernel.replace("host-tenant", { options: { tenant: "foreign" } });
    await (await running.host.bus()).publish({ type: EventType.UiPluginChanged, source: "synthetic", subject: null, data: { tenant: "foreign" } });
    await expect(stream.events.next()).rejects.toMatchObject({ code: "forbidden_scope" });
  } finally { abort.abort(); await stream.events.return(undefined); }
});

test.each(["unchanged", "remounted"] as const)("a primed replay item checks %s Host authority at delivery", async (authority) => {
  const running = await fixture("default", 1000);
  const { session } = await running.host.createSession({ caller: ANN });
  const abort = new AbortController();
  const stream = await running.server.dispatch.subscribe({ method: "events.subscribe", params: { types: ["session.created"], after: "0" }, caller: who("default"), signal: abort.signal });
  try {
    if (authority === "remounted") {
      await running.host.kernel.replace("host-tenant", { options: { tenant: "foreign" } });
      await expect(stream.events.next()).rejects.toMatchObject({ code: "forbidden_scope" });
    } else {
      expect((await stream.events.next()).value).toMatchObject({ event: { data: { session_id: session.id } } });
    }
  } finally { abort.abort(); await stream.events.return(undefined); }
});
