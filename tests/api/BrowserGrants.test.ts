import { afterEach, expect, test } from "bun:test";
import { createClient, createLocalClient, HARNESS_PREFIX } from "@agent-harness/client-sdk";
import { AiCallerKind, AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { prepareBrowserAction, authorizeBrowser, browserConsentView } from "@agent-harness/sessions/services";
import { ANN, BOB, cleanup, startServer } from "./Support";
afterEach(cleanup);
async function setup() {
  const { host, url, server } = await startServer({}, { ownHost: false }); const { session } = await host.createSession({ caller: ANN });
  const controller = { controllerInstanceId: "ordinary_consent", controllerEpoch: 1 }; host.browserAutomationRelay.bindController(controller);
  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  const input = { sessionId: session.id, requestId: "ordinary-consent", origins: ["https://example.com"], expiresAt: Date.now() + 60_000 };
  return { host, url, server, session, controller, client, input };
}
test("ordinary REST consent is idempotent and local SDK views expose no native identity", async () => {
  const f = await setup(); const first = await f.client.browser.grants.create(f.input);
  expect(first).toMatchObject({ state: "approved", screenshots: false, origins: f.input.origins });
  expect(await f.client.browser.grants.create(f.input)).toEqual(first);
  await expect(f.client.browser.grants.create({ ...f.input, screenshots: true })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  const local = createLocalClient(async request => { const result = await f.server.dispatch({ method: request.method, params: request.params, caller: { caller: ANN, tenant: "default", scopes: ["*"] } }); return result.ok ? result.data : { ok: false, error: result.error }; });
  const list = await local.browser.grants.list({ sessionId: f.session.id });
  expect(list).toEqual({ available: true, items: [first] }); expect(JSON.stringify(list)).not.toContain("controller");
  await expect(f.client.browser.grants.revoke({ grantId: first.id, expectedRevision: first.revision + 1 })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  const revoked = await f.client.browser.grants.revoke({ grantId: first.id, expectedRevision: first.revision });
  expect(await f.client.browser.grants.create(f.input)).toEqual(revoked);
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toHaveLength(1);
});
test("concurrent same-request different-body consent admits one grant and one committed fact", async () => {
  const f = await setup(), bus = await f.host.bus(), head = await bus.head();
  const results = await Promise.allSettled([f.client.browser.grants.create({ ...f.input, screenshots: false }), f.client.browser.grants.create({ ...f.input, screenshots: true })]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find(result => result.status === "rejected")).toMatchObject({ status: "rejected", reason: { code: AiErrorCode.VersionConflict } });
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toHaveLength(1);
  expect((await bus.read([EventType.BrowserGrantChanged], head, 20)).events).toHaveLength(1);
});
test.each(["http://127.0.0.1:3000", "https://tauri.localhost", "https://*.example.com", "https://user:pass@example.com", "https://example.com/path", "https://metadata.google.internal", "https://example.com/"])("public consent rejects protected or noncanonical origin %s", async origin => {
  const f = await setup(); await expect(f.client.browser.grants.create({ ...f.input, origins: [origin] })).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toEqual([]);
});
test.each(["agha_other_tenant_secret", "agha_bob_secret", "agha_reader_secret"])("ordinary consent refuses foreign tenant/person or missing scope: %s", async token => {
  const f = await setup(), client = createClient({ baseUrl: f.url, token });
  await expect(client.browser.grants.create(f.input)).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toEqual([]);
});
test("service caller cannot grant and old controller grants never revive after rotation", async () => {
  const f = await setup(); await expect(f.host.createBrowserGrant({ ...f.input, caller: { ...ANN, kind: AiCallerKind.Service } })).rejects.toThrow();
  const grant = await f.client.browser.grants.create(f.input);
  f.host.browserAutomationRelay.bindController({ ...f.controller, controllerEpoch: 2 });
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items[0]?.state).toBe("unavailable");
  expect((await f.client.browser.grants.create(f.input)).id).toBe(grant.id);
  await expect(f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "old-grant-open", action: { kind: "open", url: "https://example.com/" } }, f.host.browserAutomationRelay.authority()))).rejects.toThrow();
});
test("controller rotation during async consent rolls back the grant and private fact", async () => {
  const f = await setup(), bus = await f.host.bus(), head = await bus.head();
  const pending = f.host.createBrowserGrant({ ...f.input, caller: ANN });
  f.host.browserAutomationRelay.bindController({ ...f.controller, controllerEpoch: 2 });
  await expect(pending).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toEqual([]);
  expect((await bus.read([EventType.BrowserGrantChanged], head, 20)).events).toEqual([]);
});
test("consent detaches origins before asynchronous authorization", async () => {
  const f = await setup(), origins = ["https://example.com"];
  const pending = f.host.createBrowserGrant({ ...f.input, caller: ANN, origins });
  origins[0] = "https://different.example";
  expect((await pending).origins).toEqual(["https://example.com"]);
});
test("same-body replay after expiry returns the original consent without renewal", async () => {
  const f = await setup(), original = await f.client.browser.grants.create(f.input), scope = f.host.browserAutomationRelay.authority();
  const replay = await f.host.withEnv(async env => {
    const future = new Date(f.input.expiresAt + 1), clock = { ...env.clock, now: () => future };
    const grant = await authorizeBrowser({ ...env, clock }, { caller: ANN, ...f.input, navigation: { kind: "approved_origins", origins: f.input.origins }, screenshots: false }, scope);
    return browserConsentView(grant, scope, future.getTime());
  });
  expect(replay).toMatchObject({ id: original.id, expiresAt: original.expiresAt, state: "expired" });
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toHaveLength(1);
});
test("unavailable controller blocks fresh consent while an existing grant remains revocable", async () => {
  const f = await setup(), grant = await f.client.browser.grants.create(f.input);
  f.host.browserAutomationRelay.bindController(null);
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).available).toBe(false);
  await expect(f.client.browser.grants.create({ ...f.input, requestId: "unavailable" })).rejects.toThrow();
  expect((await f.client.browser.grants.revoke({ grantId: grant.id, expectedRevision: grant.revision })).state).toBe("revoked");
});
test("legacy public grants without controller binding never become live", async () => {
  const f = await setup(), grant = await f.client.browser.grants.create(f.input);
  await f.host.withEnv(async env => { const row = await env.uow.browserAutomation.get(grant.id); if (row?.kind !== "grant") throw Error("fixture grant absent"); const { controller: _legacy, ...old } = row; await env.uow.browserAutomation.replace({ ...old, revision: row.revision + 1 }, row.revision); });
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items[0]?.state).toBe("unavailable");
  await expect(f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "legacy-open", action: { kind: "open", url: "https://example.com/" } }, f.host.browserAutomationRelay.authority()))).rejects.toThrow();
});
test.each(["navigation", "controller", "caller", "tenant"] as const)("ordinary API rejects caller-supplied %s authority", async key => {
  const f = await setup();
  const response = await fetch(`${f.url}${HARNESS_PREFIX}/browser/grants`, { method: "POST", headers: { authorization: "Bearer agha_ann_secret", "content-type": "application/json" }, body: JSON.stringify({ session_id: f.input.sessionId, request_id: "forged", origins: f.input.origins, screenshots: false, expires_at: f.input.expiresAt, [key]: "forged" }) });
  expect(response.status).toBe(400); expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toEqual([]);
});
test.each(["queued", "claimed"] as const)("revoke fences %s input but never fabricates native cleanup", async phase => {
  const f = await setup(), grant = await f.client.browser.grants.create(f.input), relay = f.host.browserAutomationRelay;
  const open = await f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "owned-open", action: { kind: "open", url: "https://example.com/" } }, relay.authority()));
  const operation = { signal: AbortSignal.timeout(10_000), async assertCurrent() {} };
  if (phase === "claimed") await relay.claim(f.controller, open.id, operation);
  await f.client.browser.grants.revoke({ grantId: grant.id, expectedRevision: grant.revision });
  expect(await relay.claim(f.controller, open.id, operation)).toBeNull();
  const action = await f.host.withEnv(env => env.uow.browserAutomation.get(open.id));
  if (action?.kind !== "action") throw Error("expected the revoked browser action record");
  expect(action.state).toMatchObject({ phase: "terminal", receipt: { kind: phase === "claimed" ? "uncertain" : "refused" } });
  const replay = await f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "owned-open", action: { kind: "open", url: "https://example.com/" } }, relay.authority()));
  expect(replay).toEqual(action);
  await expect(f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "new-after-revoke", action: { kind: "open", url: "https://example.com/" } }, relay.authority()))).rejects.toThrow();
  expect(relay.cleanupStatus().retainedNativePages).toBe(phase === "claimed" ? 1 : 0);
  if (phase === "claimed") await relay.pageRelease({ kind: "closed", identity: open.request.identity, cleanupOperationId: open.request.cleanupOperationId, fixture: null }, operation);
});
test("screenshot permission is denied unless the person explicitly granted it", async () => {
  const f = await setup(), relay = f.host.browserAutomationRelay;
  const grant = await f.client.browser.grants.create(f.input);
  const open = await f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "open", action: { kind: "open", url: "https://example.com/" } }, relay.authority()));
  const operation = { signal: AbortSignal.timeout(10_000), async assertCurrent() {} }; await relay.claim(f.controller, open.id, operation);
  await relay.receipt({ kind: "opened", identity: open.request.identity, actionId: open.id, pageEpoch: 1, documentId: "ordinary_document", url: "https://example.com/", title: "candidate transport only" }, operation);
  await expect(f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "screenshot-denied", pageId: open.pageId, action: { kind: "screenshot", expectedPageEpoch: 1, documentId: "ordinary_document" } }, relay.authority()))).rejects.toThrow();
  expect(await f.host.withEnv(env => env.uow.browserAutomation.list("action", f.session.id, 200))).toHaveLength(1);
  await relay.pageRelease({ kind: "closed", identity: open.request.identity, cleanupOperationId: open.request.cleanupOperationId, fixture: null }, operation);
});
test("expired consent cannot admit a new action", async () => {
  const f = await setup(), relay = f.host.browserAutomationRelay, grant = await f.client.browser.grants.create(f.input);
  await f.host.withEnv(async env => { const row = await env.uow.browserAutomation.get(grant.id); if (row?.kind !== "grant") throw Error("fixture grant absent"); await env.uow.browserAutomation.replace({ ...row, revision: row.revision + 1, expiresAt: Date.now() - 1 }, row.revision); });
  await expect(f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "expired-open", action: { kind: "open", url: "https://example.com/" } }, relay.authority()))).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items[0]?.state).toBe("expired");
});
test("failed consent transaction publishes no private grant fact or row", async () => {
  const f = await setup(), relay = f.host.browserAutomationRelay;
  const bus = await f.host.bus(), head = await bus.head();
  await expect(f.host.withEnv(async env => { await authorizeBrowser(env, { caller: ANN, sessionId: f.session.id, requestId: "rolled-back", navigation: { kind: "approved_origins", origins: ["https://example.org"] }, screenshots: true, expiresAt: Date.now() + 60_000 }, relay.authority()); throw Error("rollback"); })).rejects.toThrow();
  expect((await bus.read([EventType.BrowserGrantChanged], head, 20)).events).toEqual([]);
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toHaveLength(0);
});
test("another person cannot revoke consent and another session lists none of its records", async () => {
  const f = await setup(), grant = await f.client.browser.grants.create(f.input), { session: other } = await f.host.createSession({ caller: ANN });
  await expect(f.host.revokeBrowserGrant({ caller: BOB, grantId: grant.id, expectedRevision: grant.revision })).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: other.id })).items).toEqual([]);
});
test.each([0, 660_000] as const)("consent lifetime offset %s is server refused", async duration => {
  const f = await setup(); await expect(f.client.browser.grants.create({ ...f.input, expiresAt: Date.now() + duration })).rejects.toThrow();
  expect((await f.client.browser.grants.list({ sessionId: f.session.id })).items).toEqual([]);
});
