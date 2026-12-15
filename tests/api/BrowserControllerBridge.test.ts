import { afterEach, expect, test } from "bun:test";
import { privateBrowserLifecycle } from "@agent-harness/api";
import { createBrowserNativeAssertion } from "@agent-harness/api/native/BrowserCustody";
import { createFakeOwner, OWNER_PLATFORMS, type FakeOwner } from "./BrowserOwnerFake";
import { BrowserControllerPrivatePath, BROWSER_CONTROLLER_CAPABILITY_HEADER } from "@agent-harness/protocol/BrowserAutomation";
import { createBrowserControllerBridge, type BrowserControllerRelay } from "@agent-harness/api/native/BrowserController";

const bootstrap = { controllerInstanceId: "desktop", controllerEpoch: 1, capability: "ab".repeat(32) };
function fixture() {
  let live = true, assertions = 0, claims = 0;
  const relay: BrowserControllerRelay = { async claim(_reference, _actionId, operation) { await operation.assertCurrent(); claims++; return null; }, async receipt() {}, async capture() {}, async release() {}, async pageRelease() {} };
  const bridge = createBrowserControllerBridge({ relay, async assertLive(reference) { assertions++; return { active: live, ...reference }; } });
  bridge.install(bootstrap);
  const request = (headers: Record<string, string> = {}, body: object = { controller_instance_id: "desktop", controller_epoch: 1, action_id: "a" }) => new Request(`http://127.0.0.1${BrowserControllerPrivatePath.Claim}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { bridge, relay, request, setLive(value: boolean) { live = value; }, counts: () => ({ assertions, claims }) };
}
const rejectedHeaders: Record<string, string>[] = [{}, { authorization: "Bearer user-wildcard" }, { [BROWSER_CONTROLLER_CAPABILITY_HEADER]: "cd".repeat(32) }, { [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability, origin: "http://remote.invalid" }];
test.each(rejectedHeaders)("private browser relay refuses ordinary/foreign/page authority %j", async headers => {
  const f = fixture();
  expect((await f.bridge.handle(f.request(headers)))?.status).toBe(403);
  expect(f.counts()).toEqual({ assertions: 0, claims: 0 });
});
test("claim checks actual retained native liveness on every request and emits no credential", async () => {
  const f = fixture();
  const headers = { [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability };
  expect((await f.bridge.handle(f.request(headers)))?.status).toBe(204);
  expect(f.counts().claims).toBe(1);
  f.setLive(false);
  expect((await f.bridge.handle(f.request(headers)))?.status).toBe(403);
  expect(f.counts().claims).toBe(1);
  expect(await f.bridge.assert(bootstrap)).toEqual({ active: false, controllerInstanceId: "desktop", controllerEpoch: 1 });
});
test("rotation fences in-flight claims and stale revoke cannot revoke replacement", async () => {
  const f = fixture();
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  f.relay.claim = async (_reference, _id, operation) => { entered(); await release; await operation.assertCurrent(); return null; };
  const result = f.bridge.handle(f.request({ [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability }));
  await started;
  const replacement = { ...bootstrap, controllerEpoch: 2, capability: "cd".repeat(32) };
  f.bridge.install(replacement); f.bridge.revoke(bootstrap); finish();
  expect((await result)?.status).toBe(403);
  expect(await f.bridge.assert(replacement)).toEqual({ active: true, controllerInstanceId: "desktop", controllerEpoch: 2 });
});
test("private transport is served through a disposable real HTTP listener", async () => {
  const f = fixture();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => await f.bridge.handle(request) ?? new Response(null, { status: 404 }) });
  try {
    const response = await fetch(new URL(BrowserControllerPrivatePath.Claim, server.url), { method: "POST", headers: { "content-type": "application/json", [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability }, body: JSON.stringify({ controller_instance_id: "desktop", controller_epoch: 1, action_id: "a" }), signal: AbortSignal.timeout(5000) });
    expect(response.status).toBe(204);
    expect(f.counts().claims).toBe(1);
  } finally { await server.stop(true); }
});
test("closing custody admits only separately asserted private cleanup and cannot regain input", async () => {
  const f = fixture(); let releases = 0;
  f.relay.pageRelease = async (_receipt, operation) => { await operation.assertCurrent(); releases++; };
  const bridge = createBrowserControllerBridge({ relay: f.relay, assertLive: async reference => ({ active: true, ...reference }), assertCleanupLive: async reference => ({ active: true, ...reference }) });
  bridge.install(bootstrap); await bridge.closeInputs();
  expect((await bridge.assert(bootstrap)).active).toBe(false);
  expect((await bridge.assertCleanup(bootstrap)).active).toBe(true);
  expect((await bridge.handle(f.request({ [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability })))?.status).toBe(403);
  expect(() => bridge.install({ ...bootstrap, controllerEpoch: 2 })).toThrow();
  const wire = { kind: "closed", identity: { tenant: "default", session_id: "session", pane_id: "pane", instance_id: "instance", controller_instance_id: "desktop", controller_epoch: 1, lease_epoch: 1, grant_id: "grant", expires_at: 1 }, cleanup_operation_id: "cleanup", fixture: null };
  const request = new Request(`http://127.0.0.1${BrowserControllerPrivatePath.PageRelease}`, { method: "POST", headers: { "content-type": "application/json", [BROWSER_CONTROLLER_CAPABILITY_HEADER]: bootstrap.capability }, body: JSON.stringify(wire) });
  expect((await bridge.handle(request))?.status).toBe(204);
  expect(releases).toBe(1);
});
test("closing custody has no cleanup fallback through ordinary active assertion", async () => {
  const f = fixture(); await f.bridge.closeInputs();
  expect((await f.bridge.assertCleanup(bootstrap)).active).toBe(false);
});

const fakeOwners: FakeOwner[] = [];
afterEach(async () => { await Promise.all(fakeOwners.splice(0).map(value => value.dispose())); });
test.each(OWNER_PLATFORMS)("%s: bridge liveness follows the native owner: live, stale epoch refused, revoked", async platform => {
  const owner = await createFakeOwner(platform); fakeOwners.push(owner);
  const native = await createBrowserNativeAssertion(owner.encoded(), { platform: owner.nodePlatform, spawnHelper: owner.spawnHelper });
  const relay: BrowserControllerRelay = { async claim() { return null; }, async receipt() {}, async capture() {}, async release() {}, async pageRelease() {} };
  const lifecycle = privateBrowserLifecycle({ install() {}, revoke() {}, assert: async reference => ({ active: true, ...reference }) }, native);
  const bridge = createBrowserControllerBridge({ relay, assertLive: reference => lifecycle.assertLive(reference) });
  await lifecycle.install(bootstrap, AbortSignal.timeout(1000)); bridge.install(bootstrap);
  expect(await bridge.assert(bootstrap)).toEqual({ active: true, controllerInstanceId: "desktop", controllerEpoch: 1 });
  expect((await bridge.assert({ ...bootstrap, controllerEpoch: 2 })).active).toBe(false);
  owner.liveEpoch = 2;
  expect((await bridge.assert(bootstrap)).active).toBe(false);
  owner.liveEpoch = 1; lifecycle.revoke(bootstrap);
  expect((await bridge.assert(bootstrap)).active).toBe(false);
});
