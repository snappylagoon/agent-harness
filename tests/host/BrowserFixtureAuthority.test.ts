import { afterEach, expect, test } from "bun:test";
import { authorizeBrowser, prepareBrowserAction, revokeBrowserGrant, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
import { ANN, BOB, cleanup, startServer } from "../api/Support";
import { AiCallerKind } from "@agent-harness/core";
afterEach(cleanup);
// Server start and loopback fetches slow down under the full golden run; bound them generously, not tightly.
const LOAD_TIMEOUT_MS = 20_000;
const html = "<!doctype html><title>Synthetic fixture</title><p>No user data</p>";
async function fixture() {
  const { host } = await startServer({}, { ownHost: false });
  host.browserAutomationRelay.bindController({ controllerInstanceId: "fixture_controller", controllerEpoch: 1 });
  const { session } = await host.createSession({ caller: ANN });
  const input = { caller: ANN, sessionId: session.id, requestId: "fixture", html, screenshots: true, expiresAt: Date.now() + 60_000 };
  const owned = await host.browserAutomationRelay.createOwnedFixture(input);
  return { host, session, input, owned };
}
test("real Host fixture issuance is idempotent and changed content cannot reuse its listener grant", async () => {
  const f = await fixture();
  expect((await f.host.browserAutomationRelay.createOwnedFixture(f.input)).url).toBe(f.owned.url);
  await expect(f.host.browserAutomationRelay.createOwnedFixture({ ...f.input, html: html + "changed" })).rejects.toThrow();
  expect(f.host.browserAutomationRelay.cleanupStatus().retainedListeners).toBe(1);
  expect((await fetch(f.owned.url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) })).status).toBe(200);
}, LOAD_TIMEOUT_MS);
test("concurrent same-id service caller cannot borrow a person's in-flight fixture setup", async () => {
  const { host } = await startServer({}, { ownHost: false }); const { session } = await host.createSession({ caller: ANN });
  const input = { caller: ANN, sessionId: session.id, requestId: "concurrent_fixture", html, screenshots: false, expiresAt: Date.now() + 60_000 };
  const person = host.browserAutomationRelay.createOwnedFixture(input);
  await expect(host.browserAutomationRelay.createOwnedFixture({ ...input, caller: { ...ANN, kind: AiCallerKind.Service } })).rejects.toThrow();
  expect((await person).grant.callerId).toBe(ANN.id);
  expect(host.browserAutomationRelay.cleanupStatus().retainedListeners).toBe(1);
});
test.each(["foreign_owner", "cross_session", "stale_listener"] as const)("real session storage refuses %s owned fixture authority", async boundary => {
  const f = await fixture(); const scope = f.host.browserAutomationRelay.authority();
  if (boundary === "foreign_owner") {
    await expect(f.host.browserAutomationRelay.createOwnedFixture({ ...f.input, caller: BOB, requestId: "foreign" })).rejects.toThrow();
  } else {
    const navigation = f.owned.grant.navigation;
    const target = boundary === "cross_session" ? (await f.host.createSession({ caller: ANN })).session.id : f.session.id;
    await expect(f.host.withEnv(env => authorizeBrowser(env, { caller: ANN, sessionId: target, requestId: "forged", navigation: boundary === "stale_listener" && navigation.kind === "owned_local_fixture" ? { ...navigation, listenerGeneration: navigation.listenerGeneration + 1 } : navigation, screenshots: true, expiresAt: f.input.expiresAt }, scope))).rejects.toThrow();
  }
  expect(f.host.browserAutomationRelay.cleanupStatus().retainedListeners).toBe(1);
});
test("grant revocation denies every real fixture request while claimed native custody prevents listener reuse", async () => {
  const f = await fixture(); const relay = f.host.browserAutomationRelay;
  const scope: BrowserServiceAuthority = relay.authority();
  const action = await f.host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: f.session.id, requestId: "open", action: { kind: "open", url: f.owned.url } }, scope));
  const operation = { signal: new AbortController().signal, async assertCurrent() {} };
  await relay.claim(scope.controller!, action.id, operation);
  const navigation = f.owned.grant.navigation;
  if (navigation.kind !== "owned_local_fixture") throw new Error("fixture grant missing");
  const receipt = { kind: "closed" as const, identity: action.request.identity, cleanupOperationId: action.request.cleanupOperationId, fixture: { fixtureGrantId: navigation.fixtureGrantId, listenerIdentity: navigation.listenerIdentity, listenerGeneration: navigation.listenerGeneration } };
  try {
    await f.host.withEnv(env => revokeBrowserGrant(env, { caller: ANN, grantId: f.owned.grant.id, expectedRevision: 1 }, scope));
    expect((await fetch(f.owned.url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) })).status).toBe(410);
    expect(relay.cleanupStatus()).toMatchObject({ retainedListeners: 1, retainedNativePages: 1 });
    await expect(f.host.dispose()).rejects.toThrow("cleanup unconfirmed");
    await expect(relay.waitForCleanup(AbortSignal.timeout(10))).rejects.toThrow();
    await relay.pageRelease({ ...receipt, kind: "cleanup_unconfirmed" }, operation);
    expect(relay.cleanupStatus().retainedListeners).toBe(1);
    await relay.pageRelease(receipt, operation);
    await relay.waitForCleanup(AbortSignal.timeout(1000));
    expect(relay.cleanupStatus()).toEqual({ retainedListeners: 0, retainedPages: 0, retainedNativePages: 0, retainedNativeCaptures: 0 });
  } finally { await relay.pageRelease(receipt, operation); }
});
test("deleted session cannot serve retained fixture content or create replacement authority", async () => {
  const f = await fixture();
  await f.host.deleteSession({ caller: ANN, sessionId: f.session.id });
  expect((await fetch(f.owned.url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) })).status).toBe(410);
  await expect(f.host.browserAutomationRelay.createOwnedFixture({ ...f.input, requestId: "replacement" })).rejects.toThrow();
  await f.host.browserAutomationRelay.reconcileFixtures();
  expect(f.host.browserAutomationRelay.cleanupStatus().retainedListeners).toBe(0);
});
