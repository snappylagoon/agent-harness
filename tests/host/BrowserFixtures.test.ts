import { expect, test } from "bun:test";
import { OwnedBrowserFixtures, BROWSER_FIXTURE_LIMITS } from "../../packages/host/src/browser/Fixtures";
import { browserControllerRequest, type BrowserPageRelease } from "@agent-harness/core";

const html = "<!doctype html><title>Owned fixture</title><p>synthetic</p>";
function world() {
  let now = Date.now(), tenant = "default", current = true;
  const fixtures = new OwnedBrowserFixtures({ now: () => now, tenant: () => tenant, sessionLive: async () => current });
  const input = () => ({ sessionId: "session", sessionBirth: "birth", html, expiresAt: now + 60_000 });
  const retain = (created: Awaited<ReturnType<typeof fixtures.create>>, suffix = "one") => {
    const request = browserControllerRequest({ identity: { tenant, sessionId: "session", paneId: `pane_${suffix}`, instanceId: `instance_${suffix}`, controllerInstanceId: "controller", controllerEpoch: 1, leaseEpoch: 1, grantId: `grant_${suffix}`, expiresAt: created.authority.expiresAt }, cleanupOperationId: `cleanup_${suffix}`, actionId: `open_${suffix}`, deadlineAt: now + 1000, authority: { navigation: created.authority, screenshots: false }, action: { kind: "open", url: created.url } });
    fixtures.retain(request);
    const { fixtureGrantId, listenerIdentity, listenerGeneration } = created.authority;
    return { kind: "closed", identity: request.identity, cleanupOperationId: request.cleanupOperationId, fixture: { fixtureGrantId, listenerIdentity, listenerGeneration } } satisfies BrowserPageRelease;
  };
  return { fixtures, input, retain, advance: () => { now += 60_001; }, remount: () => { tenant = "foreign"; }, endSession: () => { current = false; } };
}
test("revoked listener remains bound until exact native-close candidate, and old duplicate cannot free a reused port", async () => {
  const w = world(); const created = await w.fixtures.create(w.input()); const receipt = w.retain(created);
  const port = Number(new URL(created.url).port);
  try {
    expect((await fetch(created.url, { signal: AbortSignal.timeout(2000) })).status).toBe(200);
    await w.fixtures.disable(created.authority.fixtureGrantId);
    expect((await fetch(created.url, { signal: AbortSignal.timeout(2000) })).status).toBe(410);
    await expect(w.fixtures.create({ ...w.input(), port })).rejects.toThrow();
    expect(await w.fixtures.acknowledge({ ...receipt, kind: "cleanup_unconfirmed" })).toBe(true);
    expect(w.fixtures.status()).toEqual({ retainedListeners: 1, retainedPages: 1 });
    expect(await w.fixtures.acknowledge(receipt)).toBe(true);
    const replacement = await w.fixtures.create({ ...w.input(), port });
    expect(replacement.authority.listenerIdentity).not.toBe(created.authority.listenerIdentity);
    expect(replacement.authority.listenerGeneration).toBeGreaterThan(created.authority.listenerGeneration);
    expect(await w.fixtures.acknowledge(receipt)).toBe(true);
    expect((await fetch(replacement.url, { signal: AbortSignal.timeout(2000) })).status).toBe(200);
  } finally { await w.fixtures.acknowledge(receipt); await w.fixtures.disableAll(); }
});
test.each(["identity", "operation", "generation"] as const)("foreign fixture cleanup %s cannot free the actual listener", async field => {
  const w = world(); const created = await w.fixtures.create(w.input()); const receipt = w.retain(created);
  try {
    await w.fixtures.disable(created.authority.fixtureGrantId);
    const changed: BrowserPageRelease = { ...receipt, ...(field === "identity" ? { identity: { ...receipt.identity, instanceId: "foreign" } } : field === "operation" ? { cleanupOperationId: "foreign" } : { fixture: { ...receipt.fixture!, listenerGeneration: 2 } }) };
    expect(await w.fixtures.acknowledge(changed)).toBe(false);
    expect((await fetch(created.url, { signal: AbortSignal.timeout(2000) })).status).toBe(410);
    expect(w.fixtures.status().retainedPages).toBe(1);
  } finally { await w.fixtures.acknowledge(receipt); await w.fixtures.disableAll(); }
});
test.each(["expiry", "session_exit", "tenant_remount"] as const)("fixture %s denies content and preserves unconfirmed native custody", async event => {
  const w = world(); const created = await w.fixtures.create(w.input()); const receipt = w.retain(created);
  try {
    if (event === "expiry") w.advance(); else if (event === "session_exit") w.endSession(); else w.remount();
    await w.fixtures.reconcile();
    expect(w.fixtures.live(created.authority, "session")).toBe(false);
    expect((await fetch(created.url, { signal: AbortSignal.timeout(2000) })).status).toBe(410);
    await expect(w.fixtures.waitForCleanup(AbortSignal.timeout(10))).rejects.toThrow();
    expect(w.fixtures.status().retainedListeners).toBe(1);
  } finally { await w.fixtures.acknowledge(receipt); await w.fixtures.disableAll(); }
});
test("expired retained listeners exhaust quota instead of being unsafely reused", async () => {
  const w = world(); const receipts: BrowserPageRelease[] = [];
  try {
    for (let index = 0; index < BROWSER_FIXTURE_LIMITS.listeners; index++) receipts.push(w.retain(await w.fixtures.create(w.input()), String(index)));
    w.advance(); await w.fixtures.reconcile();
    await expect(w.fixtures.create(w.input())).rejects.toThrow("quota");
    expect(w.fixtures.status().retainedListeners).toBe(BROWSER_FIXTURE_LIMITS.listeners);
  } finally { for (const receipt of receipts) await w.fixtures.acknowledge(receipt); await w.fixtures.disableAll(); }
});
