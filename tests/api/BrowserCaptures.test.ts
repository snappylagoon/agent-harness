import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createClient } from "@agent-harness/client-sdk";
import { BrowserControllerPrivatePath, BROWSER_CONTROLLER_CAPABILITY_HEADER } from "@agent-harness/protocol/BrowserAutomation";
import { createBrowserControllerBridge } from "@agent-harness/api/native/BrowserController";
import { authorizeBrowser, prepareBrowserAction, BrowserCaptureService, getBrowserCapture, readBrowserCapture, cancelBrowserAction, revokeBrowserGrant } from "@agent-harness/sessions/services";
import { ANN, BOB, cleanup, startServer } from "./Support";
afterEach(cleanup);
// Fixed synthetic1x1 PNG; transport/storage fixture, never presented as native browser evidence.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64");
const stream = (data = png) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(data); controller.close(); } });
async function fixture(candidateBytes = png) {
  const { host, url } = await startServer({}, { ownHost: false }); const { session } = await host.createSession({ caller: ANN });
  const relay = host.browserAutomationRelay; const controller = { controllerInstanceId: "capture_fixture", controllerEpoch: 1 };
  relay.bindController(controller); const scope = relay.authority();
  await host.withEnv(env => authorizeBrowser(env, { caller: ANN, sessionId: session.id, requestId: "grant", navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: true, expiresAt: Date.now() + 60_000 }, scope));
  const operation = { signal: AbortSignal.timeout(20_000), async assertCurrent() {} };
  const open = await host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: "open", action: { kind: "open", url: "https://example.com/" } }, scope));
  await relay.claim(controller, open.id, operation);
  await relay.receipt({ kind: "opened", identity: open.request.identity, actionId: open.id, pageEpoch: 1, documentId: "fixture_document", url: "https://example.com/", title: "transport-only fixture" }, operation);
  const screenshot = await host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: "screenshot", pageId: open.pageId, action: { kind: "screenshot", expectedPageEpoch: 1, documentId: "fixture_document" } }, scope));
  await relay.claim(controller, screenshot.id, operation);
  const candidate = { artifactId: "native_png_fixture", sha256: createHash("sha256").update(candidateBytes).digest("hex"), bytes: candidateBytes.length, width: 1, height: 1, mediaType: "image/png" as const };
  await relay.receipt({ kind: "screenshot", identity: screenshot.request.identity, actionId: screenshot.id, pageEpoch: 1, documentId: "fixture_document", capture: candidate }, operation);
  const reference = { ...controller, actionId: screenshot.id, artifactId: candidate.artifactId };
  const release = { kind: "released" as const, identity: screenshot.request.identity, actionId: screenshot.id, artifactId: candidate.artifactId };
  const captures = () => host.withEnv(env => env.uow.browserAutomation.list("capture", session.id, 32));
  const action = () => host.withEnv(env => env.uow.browserAutomation.get(screenshot.id));
  const close = async () => { await relay.release(release, operation); await relay.pageRelease({ kind: "closed", identity: open.request.identity, cleanupOperationId: open.request.cleanupOperationId, fixture: null }, operation); };
  return { host, url, session, relay, scope, operation, reference, release, captures, action, close, screenshot, candidate };
}
test("private PNG staging commits scoped hash-verified bytes, then actual buffer release completes the action", async () => {
  const f = await fixture();
  try {
    await f.relay.capture(f.reference, stream(), f.operation);
    const records = await f.captures(); const capture = records[0]!;
    expect(capture.kind === "capture" && capture.state.phase).toBe("ready");
    expect((await f.action())?.state.phase).toBe("capture_pending");
    expect(await f.host.withEnv(env => env.uow.sessionFiles.countRefs("default", f.candidate.sha256))).toBe(1);
    expect((await f.host.withEnv(env => readBrowserCapture(env, { caller: ANN, captureId: capture.id }, f.scope))).data).toEqual(png);
    await expect(f.host.withEnv(env => getBrowserCapture(env, { caller: BOB, captureId: capture.id }, f.scope))).rejects.toThrow();
    await expect(f.host.withEnv(env => getBrowserCapture(env, { caller: ANN, captureId: capture.id }, { ...f.scope, tenant: "foreign" }))).rejects.toThrow();
    await f.relay.release({ ...f.release, kind: "cleanup_unconfirmed" }, f.operation);
    expect((await f.action())?.state.phase).toBe("capture_pending");
    await f.relay.release(f.release, f.operation); await f.relay.release(f.release, f.operation);
    expect((await f.action())?.state).toMatchObject({ phase: "terminal", receipt: { kind: "screenshot" } });
  } finally { await f.close(); }
});
test.each(["overflow", "hash", "dimensions"] as const)("invalid PNG %s never creates staging or a manifest", async mode => {
  const bytes = mode === "overflow" ? Buffer.concat([png, Buffer.from([0])]) : Buffer.from(png);
  if (mode === "hash") bytes[bytes.length - 1] = 0;
  if (mode === "dimensions") bytes.writeUInt32BE(2, 16);
  const f = await fixture(mode === "dimensions" ? bytes : png);
  try {
    await expect(f.relay.capture(f.reference, stream(bytes), f.operation)).rejects.toThrow();
    expect((await f.captures()).map(item => item.state.phase)).toEqual(["awaiting_bytes"]);
    await f.relay.release(f.release, f.operation);
    expect((await f.action())?.state).toMatchObject({ phase: "terminal", receipt: { kind: "refused", code: "capture_unavailable" } });
  } finally { await f.close(); }
});
test("put-before-manifest failure retains recoverable staging and retries only blob persistence", async () => {
  const f = await fixture(); let crash = true;
  const service = new BrowserCaptureService(work => f.host.withEnv(env => {
    const repository = new Proxy(env.uow.browserAutomation, { get(target, property) {
      if (property === "replace") return async (...args: Parameters<typeof target.replace>) => { if (args[0].kind === "capture" && args[0].state.phase === "ready" && crash) { crash = false; throw new Error("fixture manifest rollback"); } return target.replace(...args); };
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    const uow = new Proxy(env.uow, { get(target, property) { return property === "browserAutomation" ? repository : Reflect.get(target, property); } });
    return work({ ...env, uow });
  }), () => f.relay.authority());
  try {
    await expect(service.capture(f.reference, stream(), f.operation)).rejects.toThrow("fixture manifest rollback");
    const capture = (await f.captures())[0]!;
    expect(capture.state.phase).toBe("stored");
    expect(capture.kind === "capture" && capture.state).toHaveProperty("dataBase64");
    await expect(f.host.deleteSession({ caller: ANN, sessionId: f.session.id })).rejects.toThrow();
    await service.persist(capture.id, f.operation);
    expect((await f.captures())[0]?.state).not.toHaveProperty("dataBase64");
    await f.relay.release(f.release, f.operation);
    expect((await f.action())?.state.phase).toBe("terminal");
  } finally { await f.close(); }
});
test("late native buffer release records cleanup without undoing cancellation or replaying page input", async () => {
  const f = await fixture();
  try {
    await f.relay.capture(f.reference, stream(), f.operation);
    await f.host.withEnv(env => cancelBrowserAction(env, { caller: ANN, actionId: f.screenshot.id }, f.scope));
    await f.relay.release(f.release, f.operation);
    expect((await f.action())?.state).toMatchObject({ phase: "terminal", receipt: { kind: "uncertain" } });
    await expect(f.relay.release({ ...f.release, artifactId: "foreign" }, f.operation)).rejects.toThrow();
  } finally { await f.close(); }
});
test("private HTTP PNG upload feeds scoped SDK manifest, inert download and explicit attachment promotion", async () => {
  const f = await fixture(); const capability = "ad".repeat(32);
  const bridge = createBrowserControllerBridge({ relay: f.relay, assertLive: async reference => ({ active: true, ...reference }) });
  bridge.install({ ...f.scope.controller!, capability });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => await bridge.handle(request) ?? new Response(null, { status: 404 }) });
  const client = createClient({ baseUrl: f.url, token: "agha_ann_secret" });
  const foreign = createClient({ baseUrl: f.url, token: "agha_other_tenant_secret" });
  try {
    const url = new URL(BrowserControllerPrivatePath.Capture, server.url);
    url.searchParams.set("controller_instance_id", f.reference.controllerInstanceId); url.searchParams.set("controller_epoch", String(f.reference.controllerEpoch)); url.searchParams.set("action_id", f.reference.actionId); url.searchParams.set("artifact_id", f.reference.artifactId);
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream", authorization: "Bearer user-wildcard" }, body: png, signal: AbortSignal.timeout(5000) })).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream", [BROWSER_CONTROLLER_CAPABILITY_HEADER]: capability }, body: png, signal: AbortSignal.timeout(5000) })).status).toBe(204);
    await f.relay.release(f.release, f.operation);
    const manifest = await client.browser.captures.list({ sessionId: f.session.id }); const capture = manifest.items[0]!;
    expect(capture.sha256).toBe(f.candidate.sha256); expect(capture).not.toHaveProperty("blobKey"); expect(capture).not.toHaveProperty("identity");
    expect(await client.browser.captures.get({ captureId: capture.id })).toEqual(capture);
    await expect(foreign.browser.captures.get({ captureId: capture.id })).rejects.toMatchObject({ code: "forbidden_scope" });
    const download = await client.browser.captures.read({ captureId: capture.id });
    expect(download.contentType).toBe("application/octet-stream"); expect(await download.bytes()).toEqual(png);
    expect(await client.browser.captures.promote({ captureId: capture.id })).toMatchObject({ sessionId: f.session.id, sha256: capture.sha256 });
    expect(await f.host.withEnv(env => env.uow.sessionFiles.countRefs("default", capture.sha256))).toBe(2);
  } finally { await client.close(); await foreign.close(); await server.stop(true); await f.close(); }
});
test.each(["unshared", "shared"] as const)("abandoned staged PNG %s cleanup reuses reference-aware FileStore collection", async mode => {
  const f = await fixture();
  const service = new BrowserCaptureService(work => f.host.withEnv(env => {
    const repository = new Proxy(env.uow.browserAutomation, { get(target, property) {
      if (property === "replace") return async (...args: Parameters<typeof target.replace>) => { if (args[0].kind === "capture" && args[0].state.phase === "ready") throw new Error("fixture abandoned manifest"); return target.replace(...args); };
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    return work({ ...env, uow: new Proxy(env.uow, { get(target, property) { return property === "browserAutomation" ? repository : Reflect.get(target, property); } }) });
  }), () => f.relay.authority());
  try {
    await expect(service.capture(f.reference, stream(), f.operation)).rejects.toThrow("fixture abandoned manifest");
    const capture = (await f.captures())[0]!;
    if (capture.kind !== "capture" || capture.state.phase !== "stored") throw new Error("expected durable stored staging");
    const key = capture.state.blobKey;
    if (mode === "shared") await f.host.attach({ caller: ANN, sessionId: f.session.id, name: "explicit-shared.png", mediaType: "image/png", data: png });
    await f.host.withEnv(env => cancelBrowserAction(env, { caller: ANN, actionId: f.screenshot.id }, f.scope));
    await f.relay.release(f.release, f.operation);
    await service.reconcile(capture.id);
    expect((await f.captures())[0]?.state.phase).toBe("cleaned");
    expect(await f.host.withEnv(env => env.uow.sessionFiles.countRefs("default", f.candidate.sha256))).toBe(mode === "shared" ? 1 : 0);
    expect(await f.host.withEnv(async env => await env.files!.head("default", key) !== null)).toBe(mode === "shared");
  } finally { await f.close(); }
});
test.each(["count", "bytes"] as const)("real staging quota refuses %s exhaustion before a blob put", async mode => {
  const f = await fixture();
  try {
    await f.host.withEnv(async env => {
      const template = (await env.uow.browserAutomation.list("capture", f.session.id, 1))[0]!;
      if (template.kind !== "capture") throw new Error("expected candidate ledger");
      for (let i = 0; i < (mode === "count" ? 32 : 4); i++) await env.uow.browserAutomation.add({ ...template, id: `quota_${i}`, requestId: `quota_${i}`, nativeRelease: "released", candidate: { ...template.candidate, bytes: mode === "bytes" ? 16 * 1024 * 1024 : template.candidate.bytes }, state: { phase: "ready", blobKey: `synthetic_quota_${i}` } });
    });
    await expect(f.relay.capture(f.reference, stream(), f.operation)).rejects.toThrow("quota");
    expect((await f.captures()).find(item => item.id === `bc_${f.screenshot.id}`)?.state.phase).toBe("awaiting_bytes");
  } finally { await f.close(); }
});
test("revocation during the byte stream prevents staging while exact cleanup remains possible", async () => {
  const f = await fixture();
  try {
    const bytes = new ReadableStream<Uint8Array>({ async start(controller) {
      const grant = await f.host.withEnv(env => env.uow.browserAutomation.get(f.screenshot.request.identity.grantId));
      if (grant?.kind !== "grant") throw new Error("fixture grant missing");
      await f.host.withEnv(env => revokeBrowserGrant(env, { caller: ANN, grantId: grant.id, expectedRevision: grant.revision }, f.scope));
      controller.enqueue(png); controller.close();
    } });
    await expect(f.relay.capture(f.reference, bytes, f.operation)).rejects.toThrow();
    expect((await f.captures())[0]?.state.phase).toBe("awaiting_bytes");
    await f.relay.release(f.release, f.operation);
    expect((await f.captures())[0]).toMatchObject({ nativeRelease: "released", state: { phase: "discarded" } });
  } finally { await f.close(); }
});
test("confirmed page disposal cannot substitute for separate native PNG buffer release during shutdown", async () => {
  const f = await fixture();
  try {
    await f.relay.capture(f.reference, stream(), f.operation);
    await f.relay.pageRelease({ kind: "closed", identity: f.screenshot.request.identity, cleanupOperationId: f.screenshot.request.cleanupOperationId, fixture: null }, f.operation);
    expect(f.relay.cleanupStatus()).toMatchObject({ retainedNativePages: 0, retainedNativeCaptures: 1 });
    await expect(f.host.dispose()).rejects.toThrow("cleanup unconfirmed");
    await f.relay.release({ ...f.release, kind: "cleanup_unconfirmed" }, f.operation);
    expect(f.relay.cleanupStatus().retainedNativeCaptures).toBe(1);
    await f.relay.release(f.release, f.operation);
    await f.relay.waitForCleanup(AbortSignal.timeout(1000));
    expect(f.relay.cleanupStatus().retainedNativeCaptures).toBe(0);
  } finally { await f.close(); }
});
