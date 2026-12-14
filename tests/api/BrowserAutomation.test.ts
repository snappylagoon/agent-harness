import { afterEach, expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { authorizeBrowser, prepareBrowserAction, claimBrowserAction, acceptBrowserReceipt, acceptBrowserPageRelease, pendingBrowserActions, getBrowserRecord, cancelBrowserAction, revokeBrowserGrant, reconcileBrowserActions, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
import { createClient } from "@agent-harness/client-sdk";
import type { BrowserAction } from "@agent-harness/protocol/BrowserAutomation";
import { BrowserControllerPrivatePath, BROWSER_CONTROLLER_CAPABILITY_HEADER } from "@agent-harness/protocol/BrowserAutomation";
import { createBrowserControllerBridge } from "@agent-harness/api/native/BrowserController";
import { toWire } from "@agent-harness/protocol";
import { BrowserActionReceiptWireSchema } from "@agent-harness/protocol/BrowserAutomation";
import { ANN, BOB, cleanup, startServer } from "./Support";
afterEach(cleanup);
async function fixture() {
  const { host, url } = await startServer({}, { ownHost: false });
  const { session } = await host.createSession({ caller: ANN });
  const scope: BrowserServiceAuthority = { tenant: "default", controller: { controllerInstanceId: "fixture_controller", controllerEpoch: 1 }, fixtureLive: () => false };
  host.browserAutomationRelay.bindController(scope.controller);
  const grant = await host.withEnv(env => authorizeBrowser(env, { caller: ANN, sessionId: session.id, requestId: "grant", navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: true, expiresAt: Date.now() + 60_000 }, scope));
  const prepare = (requestId: string, action: BrowserAction, pageId?: string) => host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId, action, ...(pageId === undefined ? {} : { pageId }) }, scope));
  const open = await prepare("open", { kind: "open", url: "https://example.com/" });
  const claim = (id: string) => host.withEnv(env => claimBrowserAction(env, id, scope.controller!, scope));
  const receipt = (id: string, value: Record<string, unknown>) => host.withEnv(env => acceptBrowserReceipt(env, { identity: open.request.identity, actionId: id, ...value } as never, scope));
  return { host, url, session, scope, grant, open, prepare, claim, receipt };
}
test("visible browser commands commit privately, claim once, and pin a fresh owned pane instead of user profile state", async () => {
  const f = await fixture();
  expect(f.open.request.identity).toMatchObject({ tenant: "default", sessionId: f.session.id, controllerInstanceId: "fixture_controller", controllerEpoch: 1, grantId: f.grant.id });
  expect(f.open.request.identity.paneId).not.toBe(f.open.request.identity.instanceId);
  expect(await f.host.withEnv(env => pendingBrowserActions(env, { caller: ANN, sessionId: f.session.id }, f.scope))).toEqual([{ actionId: f.open.id, state: "queued" }]);
  expect(await f.claim(f.open.id)).toEqual(f.open.request);
  expect(await f.claim(f.open.id)).toBeNull();
  const accepted = await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "document", url: "https://example.com/", title: "fixture candidate" });
  expect(accepted?.state.phase).toBe("terminal");
  const same = await f.prepare("open", { kind: "open", url: "https://example.com/" });
  expect(same.id).toBe(f.open.id);
  const facts = (await (await f.host.bus()).read([EventType.BrowserActionChanged], 0, 20)).events;
  for (const fact of facts) expect(Object.keys(fact.data).sort()).toEqual(fact.data.state === "terminal" ? ["action_id", "outcome", "owner_id", "revision", "session_id", "state", "tenant"] : ["action_id", "owner_id", "revision", "session_id", "state", "tenant"]);
});
test("SDK reconnect reconciliation contains only scoped queued IDs and never replays claimed work", async () => {
  const f = await fixture(); const client = createClient({ baseUrl: f.url, token: "agha_ann_secret" });
  const foreign = createClient({ baseUrl: f.url, token: "agha_other_tenant_secret" });
  try {
    expect(await client.browser.actions.pending({ sessionId: f.session.id, limit: 50 })).toEqual({ items: [{ actionId: f.open.id, state: "queued" }] });
    await expect(foreign.browser.actions.pending({ sessionId: f.session.id })).rejects.toMatchObject({ code: AiErrorCode.ForbiddenScope });
    await f.claim(f.open.id);
    expect(await client.browser.actions.pending({ sessionId: f.session.id })).toEqual({ items: [] });
  } finally { await client.close(); await foreign.close(); }
});
test("private HTTP candidate transport uses the durable host relay without an ordinary-token lifecycle setter", async () => {
  const f = await fixture();
  const capability = "ac".repeat(32);
  const bridge = createBrowserControllerBridge({ relay: f.host.browserAutomationRelay, onControllerChanged: f.host.browserAutomationRelay.bindController, assertLive: async reference => ({ active: true, ...reference }) });
  bridge.install({ ...f.scope.controller!, capability });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => await bridge.handle(request) ?? new Response(null, { status: 404 }) });
  const post = (path: string, value: unknown, privateCapability = true) => fetch(new URL(path, server.url), { method: "POST", headers: { "content-type": "application/json", ...(privateCapability ? { [BROWSER_CONTROLLER_CAPABILITY_HEADER]: capability } : { authorization: "Bearer user-wildcard" }) }, body: JSON.stringify(value), signal: AbortSignal.timeout(5000) });
  try {
    const body = { controller_instance_id: "fixture_controller", controller_epoch: 1, action_id: f.open.id };
    expect((await post(BrowserControllerPrivatePath.Claim, body, false)).status).toBe(403);
    const claimed = await post(BrowserControllerPrivatePath.Claim, body);
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ action_id: f.open.id });
    expect((await post(BrowserControllerPrivatePath.Claim, body)).status).toBe(204);
    const candidate = toWire(BrowserActionReceiptWireSchema, { identity: f.open.request.identity, actionId: f.open.id, kind: "opened", pageEpoch: 1, documentId: "fixture_candidate", url: "https://example.com/", title: "transport-only candidate, no browser launched" });
    expect((await post(BrowserControllerPrivatePath.Receipt, candidate)).status).toBe(204);
    expect((await post(BrowserControllerPrivatePath.Receipt, candidate)).status).toBe(204);
    const stored = await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: f.open.id }, f.scope));
    expect(stored.state.phase).toBe("terminal");
    const navigation = await f.prepare("navigate", { kind: "navigate", expectedPageEpoch: 1, url: "https://example.com/next" }, f.open.pageId);
    expect((await post(BrowserControllerPrivatePath.Claim, { ...body, action_id: navigation.id })).status).toBe(200);
    const wrongKind = toWire(BrowserActionReceiptWireSchema, { identity: navigation.request.identity, actionId: navigation.id, kind: "acted", pageEpoch: 2, documentId: "next_document" });
    expect((await post(BrowserControllerPrivatePath.Receipt, wrongKind)).status).toBe(403);
    expect((await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: navigation.id }, f.scope))).state.phase).toBe("claimed");
    const opened = toWire(BrowserActionReceiptWireSchema, { identity: navigation.request.identity, actionId: navigation.id, kind: "opened", pageEpoch: 2, documentId: "next_document", url: "https://example.com/next", title: "ready navigation fixture" });
    expect((await post(BrowserControllerPrivatePath.Receipt, opened)).status).toBe(204);
    expect((await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: navigation.id }, f.scope))).state).toMatchObject({ phase: "terminal", receipt: { kind: "opened", pageEpoch: 2, documentId: "next_document", url: "https://example.com/next" } });
  } finally {
    await f.host.browserAutomationRelay.pageRelease({ identity: f.open.request.identity, cleanupOperationId: f.open.request.cleanupOperationId, fixture: null, kind: "closed" }, { signal: new AbortController().signal, async assertCurrent() {} });
    bridge.revoke(f.scope.controller!); await server.stop(true);
  }
});
test.each(["queued", "claimed"] as const)("cancel of %s browser work records refusal or uncertainty without a synthetic successful action", async phase => {
  const f = await fixture(); if (phase === "claimed") await f.claim(f.open.id);
  const cancelled = await f.host.withEnv(env => cancelBrowserAction(env, { caller: ANN, actionId: f.open.id }, f.scope));
  expect(cancelled.state.phase === "terminal" ? cancelled.state.receipt.kind : "unexpected").toBe(phase === "claimed" ? "uncertain" : "refused");
  expect(await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "late", url: "https://example.com/", title: "late candidate" })).toBeNull();
  expect(await f.claim(f.open.id)).toBeNull();
});
test("revoked grant closes owned page and fences exact late native receipt", async () => {
  const f = await fixture(); await f.claim(f.open.id);
  await f.host.withEnv(env => revokeBrowserGrant(env, { caller: ANN, grantId: f.grant.id, expectedRevision: 1 }, f.scope));
  expect(await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "late", url: "https://example.com/", title: "late" })).toBeNull();
  const page = await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: f.open.pageId }, f.scope));
  expect(page.state.phase).toBe("closed");
});
test("controller restart reconciliation never transfers an already claimed action to its replacement", async () => {
  const f = await fixture(); await f.claim(f.open.id);
  const replacement = { ...f.scope, controller: { controllerInstanceId: "replacement", controllerEpoch: 2 } };
  await f.host.withEnv(env => reconcileBrowserActions(env, f.session.id, replacement));
  const action = await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: f.open.id }, replacement));
  expect(action.kind === "action" && action.state.phase === "terminal" ? action.state.receipt.kind : "unexpected").toBe("uncertain");
});
test("snapshot refs bind mutation and stale-page recovery permits a fresh observation without replay", async () => {
  const f = await fixture(); await f.claim(f.open.id);
  await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "document", url: "https://example.com/", title: "fixture" });
  const snap = await f.prepare("snapshot", { kind: "snapshot", expectedPageEpoch: 1, maxNodes: 10, maxTextChars: 100 }, f.open.pageId); await f.claim(snap.id);
  await f.receipt(snap.id, { kind: "snapshot", pageEpoch: 1, documentId: "document", snapshotId: "snapshot", nodes: [{ elementRef: "original", role: "textbox", name: "Fixture" }], truncated: false });
  await expect(f.prepare("forged", { kind: "type", expectedPageEpoch: 1, documentId: "document", snapshotId: "snapshot", elementRef: "forged", text: "synthetic" }, f.open.pageId)).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  const click = await f.prepare("click", { kind: "click", expectedPageEpoch: 1, documentId: "document", snapshotId: "snapshot", elementRef: "original" }, f.open.pageId); await f.claim(click.id);
  await f.receipt(click.id, { kind: "refused", code: "stale_page", currentPage: { pageEpoch: 2, documentId: "new_document" } });
  await expect(f.prepare("replay", click.request.action, f.open.pageId)).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
  expect((await f.prepare("fresh_snapshot", { kind: "snapshot", expectedPageEpoch: 2, maxNodes: 10, maxTextChars: 100 }, f.open.pageId)).request.action.kind).toBe("snapshot");
});
test.each(["tenant", "owner", "controller", "epoch"] as const)("foreign %s cannot use private browser state or settle native candidate receipts", async boundary => {
  const f = await fixture(); await f.claim(f.open.id);
  if (boundary === "tenant" || boundary === "owner") {
    await expect(f.host.withEnv(env => getBrowserRecord(env, { caller: boundary === "owner" ? BOB : ANN, id: f.open.id }, { ...f.scope, tenant: boundary === "tenant" ? "foreign" : f.scope.tenant }))).rejects.toMatchObject({ code: AiErrorCode.BrowserResourceNotFound });
  } else {
    const identity = { ...f.open.request.identity, ...(boundary === "controller" ? { controllerInstanceId: "foreign" } : { leaseEpoch: 2 }) };
    expect(await f.receipt(f.open.id, { identity, kind: "closed" })).toBeNull();
  }
});
test("rollback leaves no browser command, grant or transactional notification", async () => {
  const f = await fixture(); const bus = await f.host.bus(); const head = await bus.head();
  const { session } = await f.host.createSession({ caller: ANN });
  await expect(f.host.withEnv(async env => { await authorizeBrowser(env, { caller: ANN, sessionId: session.id, requestId: "rollback", navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: false, expiresAt: Date.now() + 60_000 }, f.scope); throw new Error("fixture rollback"); })).rejects.toThrow("fixture rollback");
  expect((await bus.read([EventType.BrowserGrantChanged], head, 20)).events).toEqual([]);
  expect(await f.host.withEnv(env => env.uow.browserAutomation.list("grant", session.id, 20))).toEqual([]);
});
test.each(["operation", "fixture_generation", "identity"] as const)("foreign cleanup %s cannot release a retained native page", async changed => {
  const f = await fixture(); await f.claim(f.open.id);
  const value = { kind: "closed" as const, identity: { ...f.open.request.identity }, cleanupOperationId: f.open.request.cleanupOperationId, fixture: null as null | { fixtureGrantId: string; listenerIdentity: string; listenerGeneration: number } };
  if (changed === "operation") value.cleanupOperationId = "stale_cleanup";
  if (changed === "identity") value.identity.instanceId = "replacement";
  if (changed === "fixture_generation") value.fixture = { fixtureGrantId: "foreign", listenerIdentity: "foreign", listenerGeneration: 2 };
  expect(await f.host.withEnv(env => acceptBrowserPageRelease(env, value, f.scope))).toBeNull();
  const page = await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: f.open.pageId }, f.scope));
  expect(page.kind === "page" ? page.cleanup.phase : "unexpected").toBe("retained");
});
test("takeover/cancel revokes input while exact native close remains independently confirmable and idempotent", async () => {
  const f = await fixture(); await f.claim(f.open.id);
  await f.host.withEnv(env => cancelBrowserAction(env, { caller: ANN, actionId: f.open.id }, f.scope));
  await f.host.browserAutomationRelay.closeInputs();
  const scope = f.host.browserAutomationRelay.authority();
  expect(scope.controller).toBeNull();
  const value = { kind: "cleanup_unconfirmed" as const, identity: f.open.request.identity, cleanupOperationId: f.open.request.cleanupOperationId, fixture: null };
  const unconfirmed = await f.host.withEnv(env => acceptBrowserPageRelease(env, value, scope));
  expect(unconfirmed?.cleanup.phase).toBe("unconfirmed");
  const closed = await f.host.withEnv(env => acceptBrowserPageRelease(env, { ...value, kind: "closed" }, scope));
  expect(closed?.cleanup.phase).toBe("confirmed");
  const duplicate = await f.host.withEnv(env => acceptBrowserPageRelease(env, { ...value, kind: "closed" }, scope));
  expect(duplicate?.revision).toBe(closed?.revision);
  expect((await f.host.withEnv(env => acceptBrowserPageRelease(env, value, scope)))?.cleanup.phase).toBe("confirmed");
});
test("durable deadline wins over a late successful native candidate before a recovery tick", async () => {
  const f = await fixture(); await f.claim(f.open.id);
  await f.host.kernel.replace("clock", { module: "@agent-harness/plugin-clock/Manual", options: { start: new Date(f.open.request.deadlineAt + 1).toISOString() } });
  const result = await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "late", url: "https://example.com/", title: "late candidate" });
  expect(result?.state.phase === "terminal" ? result.state.receipt.kind : "unexpected").toBe("uncertain");
});
test.each(["queued", "claimed"] as const)("current session access fences %s work after ownership changes", async phase => {
  const f = await fixture(); if (phase === "claimed") await f.claim(f.open.id);
  await f.host.withEnv(async env => { const session = (await env.uow.sessions.get(f.session.id))!; session.ownerId = BOB.id; await env.uow.sessions.save(session); });
  if (phase === "queued") expect(await f.claim(f.open.id)).toBeNull();
  else expect(await f.receipt(f.open.id, { kind: "opened", pageEpoch: 1, documentId: "d", url: "https://example.com/", title: "candidate" })).toBeNull();
});
test.each(["queued", "claimed"] as const)("existing Host recovery reconciliation expires %s actions without replay or invented cleanup", async phase => {
  const f = await fixture(); const relay = f.host.browserAutomationRelay;
  const operation = { signal: AbortSignal.timeout(10_000), async assertCurrent() {} };
  if (phase === "claimed") await relay.claim(f.scope.controller!, f.open.id, operation);
  try {
    await f.host.kernel.replace("clock", { module: "@agent-harness/plugin-clock/Manual", options: { start: new Date(f.open.request.deadlineAt + 1).toISOString() } });
    await relay.reconcileFixtures();
    expect((await f.host.withEnv(env => getBrowserRecord(env, { caller: ANN, id: f.open.id }, f.scope))).state).toMatchObject({ phase: "terminal", receipt: { kind: phase === "queued" ? "refused" : "uncertain" } });
    expect(await relay.claim(f.scope.controller!, f.open.id, operation)).toBeNull();
    expect(await f.host.withEnv(env => env.uow.browserAutomation.pendingActions("foreign", 100))).toEqual([]);
    expect(relay.cleanupStatus().retainedNativePages).toBe(phase === "claimed" ? 1 : 0);
  } finally { if (phase === "claimed") await relay.pageRelease({ kind: "closed", identity: f.open.request.identity, cleanupOperationId: f.open.request.cleanupOperationId, fixture: null }, operation); }
});
