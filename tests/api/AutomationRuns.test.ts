import { afterEach, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk";
import { Scope, WireErrorCode } from "@agent-harness/protocol";
import { createHash } from "node:crypto";
import { deferred, withTimeout, type ExecutorResult, type ExecutorRequest, type ExecutorHandle, type StopReceipt } from "@agent-harness/core";
import { AutomationRunDriver } from "../../packages/host/src/automation/Driver";
import { AiCallerKind, AiErrorCode, AUTOMATION_CEILINGS, AutomationTarget } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { AutomationArtifactService, readAutomationArtifact } from "@agent-harness/sessions/services";
import { applyAutomationRunEvent, requestAutomationGrant, decideAutomationGrant, revokeAutomationGrant, startAutomationRun, cancelAutomationRun, getAutomationRun, retryAutomationRun } from "@agent-harness/sessions/services";
import type { AutomationRun, AutomationAttempt } from "@agent-harness/sessions";
import { ANN, BOB, cleanup, startServer } from "./Support";

afterEach(cleanup);
async function fixture(trace = false, tenant = "default", artifactCount: number = AUTOMATION_CEILINGS.artifactCount) {
  const running = await startServer(tenant === "default" ? {} : { tenant }, { ownHost: false });
  const { host } = running;
  const { session } = await host.createSession({ caller: ANN, tenant });
  const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, name: "Fixture", source: "// exact\r\n\0😀", manifest: { apiVersion: 1, language: "typescript" } });
  const input = { caller: ANN, sessionId: session.id, requestId: "approval", scriptId: script.id, revision: script.revision, inputs: { message: "unchanged\0" }, target: AutomationTarget.WindowsLocal, policy: { network: { kind: "public_origins" as const, origins: ["https://example.com"] }, uploadFileIds: [], capture: { kind: "standard" as const, screenshots: true, downloads: false, logs: false }, limits: { ...AUTOMATION_CEILINGS, artifactCount } }, sensitiveTraceRequested: trace, expiresAt: Date.now() + 120_000 };
  const grant = await host.withEnv(env => requestAutomationGrant(env, input));
  const approve = () => host.withEnv(env => decideAutomationGrant(env, { caller: ANN, grantId: grant.id, expectedRevision: 1, decision: "approve", allowSensitiveCapture: trace }));
  const start = (digest: string | null = "a".repeat(64), requestId = "run") => host.withEnv(env => startAutomationRun(env, { caller: ANN, sessionId: session.id, requestId, grantId: grant.id, inputs: input.inputs }, { runtimeBundleSha256: digest }));
  const event = (id: string, value: Parameters<typeof applyAutomationRunEvent>[2]) => host.withEnv(env => applyAutomationRunEvent(env, id, value));
  return { ...running, session, script, input, grant, approve, start, event };
}
const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code: string }) => error.code);
function attempt(run: AutomationRun): AutomationAttempt { if (!("attempt" in run.state)) throw new Error("fixture has no attempt"); return run.state.attempt; }
const evidence = (run: AutomationRun) => ({ identity: attempt(run), workerId: attempt(run).workerId });
async function fixtureRunPhase(f: Awaited<ReturnType<typeof fixture>>, id: string, phase: string): Promise<AutomationRun> {
  return withTimeout(5, async () => {
    while (true) {
      const current = await f.host.withEnv(env => env.uow.automationRuns.get(id));
      if (current?.state.phase === phase) return current;
      await Bun.sleep(10);
    }
  }, () => new Error(`STALE: fixture run did not reach ${phase}`));
}
function fixtureExecutor(f: Awaited<ReturnType<typeof fixture>>, data: Uint8Array) {
  const completed = deferred<ExecutorResult>();
  const entered = deferred<ExecutorRequest>();
  const failures: unknown[] = [];
  let handle: ExecutorHandle;
  let stop: StopReceipt["kind"] = "cleanup_unconfirmed";
  let released = 0;
  let starts = 0;
  const driver = new AutomationRunDriver({ transaction: work => f.host.withEnv(work), tenant: "default", workerId: "fixture_worker", activatedBundleSha256: "a".repeat(64), report: failure => failures.push(failure), executor: { async start(request) {
    starts++;
    handle = { identity: { ...request }, result: completed.promise, cancel: async () => ({ kind: stop, identity: request }), readArtifact: async () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(data); controller.close(); } }), releaseArtifacts: async () => { released++; return { kind: "released", identity: request }; } };
    entered.resolve(request); return { kind: "started", handle };
  } } });
  return { driver, entered, completed, failures, exited: () => { stop = "exited"; }, released: () => released, starts: () => starts, handle: () => handle! };
}

test("durable admission without an activated runtime explicitly rejects and never claims execution", async () => {
  const f = await fixture(); await f.approve();
  const run = await f.start(null);
  expect(run.state).toMatchObject({ phase: "terminal", outcome: "rejected", reason: "runtime_unavailable" });
  expect(run.snapshot.runtimeBundleSha256).toBeNull();
  expect((await f.start(null)).id).toBe(run.id);
});

test("REST SDK carries exact opaque input keys and projects durable rejection without source or tenant", async () => {
  const f = await fixture();
  const sdk = createClient({ baseUrl: f.url, token: "agha_ann_secret" });
  try {
    const inputs = { camelCase: { snake_case: "exact", MixedKEY: "\0\r\n😀" } };
    const { caller: _caller, ...grantInput } = f.input;
    const grant = await sdk.automation.grants.request({ ...grantInput, requestId: "sdk_approval", inputs });
    const approved = await sdk.automation.grants.decide({ grantId: grant.id, expectedRevision: grant.revision, decision: "approve", allowSensitiveCapture: false });
    const run = await sdk.automation.runs.start({ sessionId: f.session.id, requestId: "sdk_run", grantId: approved.id, inputs });
    expect(run.state).toMatchObject({ phase: "terminal", outcome: "rejected", reason: "runtime_unavailable" });
    expect(run).not.toHaveProperty("snapshot");
    expect(run).not.toHaveProperty("tenant");
    expect((await sdk.automation.runs.get({ runId: run.id })).id).toBe(run.id);
    const saved = await f.host.withEnv(env => env.uow.automationRuns.get(run.id));
    expect(saved?.snapshot.inputs).toEqual(inputs);
  } finally { await sdk.close(); }
});

test.each([Scope.AutomationRead, Scope.AutomationRun, Scope.AutomationWrite] as const)("%s never grants approval authority", async scope => {
  const f = await fixture();
  const decision = await f.server.dispatch({ method: "automation.grants.decide", caller: { caller: ANN, tenant: "default", scopes: [scope] }, params: { grant_id: f.grant.id, expected_revision: 1, decision: "approve", allow_sensitive_capture: false } });
  expect(decision.ok).toBe(false);
  expect((await f.host.getAutomationGrant({ caller: ANN, grantId: f.grant.id })).state.kind).toBe("pending");
});

test.each(["default", "primary"])("same caller under another tenant cannot cross %s automation API authority", async tenant => {
  const f = await fixture(false, tenant); await f.approve(); const run = await f.start(null);
  const sdk = createClient({ baseUrl: f.url, token: "agha_other_tenant_secret" });
  try {
    expect(await code(sdk.automation.scripts.get({ scriptId: f.script.id }))).toBe(WireErrorCode.ForbiddenScope);
    expect(await code(sdk.automation.grants.get({ grantId: f.grant.id }))).toBe(WireErrorCode.ForbiddenScope);
    expect(await code(sdk.automation.runs.get({ runId: run.id }))).toBe(WireErrorCode.ForbiddenScope);
    const head = await (await f.host.bus()).head();
    const { caller: _caller, ...grantInput } = f.input;
    expect(await code(sdk.automation.grants.request({ ...grantInput, requestId: "foreign_request" }))).toBe(WireErrorCode.ForbiddenScope);
    expect(await code(sdk.automation.runs.start({ sessionId: f.session.id, requestId: "foreign_run", grantId: f.grant.id, inputs: f.input.inputs }))).toBe(WireErrorCode.ForbiddenScope);
    expect((await (await f.host.bus()).read([EventType.AutomationRunChanged, EventType.AutomationGrantChanged], head, 20)).events).toEqual([]);
  } finally { await sdk.close(); }
});

test("run pins exact source and request identity across source deletion and reconnect", async () => {
  const f = await fixture(); await f.approve();
  const run = await f.start();
  await f.host.deleteAutomationScript({ caller: ANN, scriptId: f.script.id, expectedRevision: 1 });
  const again = await f.start();
  expect(again.id).toBe(run.id);
  expect(again.snapshot.source).toBe(f.script.source);
  expect(again.snapshot.sourceSha256).toBe(f.script.sourceSha256);
  expect(await code(f.start(undefined, "other"))).toBe(AiErrorCode.VersionConflict);
  expect(await code(f.host.withEnv(env => startAutomationRun(env, { caller: ANN, sessionId: f.session.id, requestId: "run", grantId: f.grant.id, inputs: { changed: true } }, { runtimeBundleSha256: "a".repeat(64) })))).toBe(AiErrorCode.VersionConflict);
});

test.each(["wrong epoch", "wrong worker", "wrong session", "duplicate"] as const)("%s evidence cannot complete a running attempt", async kind => {
  const f = await fixture(); await f.approve();
  let run = await f.start();
  run = await f.event(run.id, { kind: "claim", workerId: "worker", attemptId: "attempt", leaseMs: 30_000 });
  const claim = evidence(run);
  run = await f.event(run.id, { kind: "started", ...claim });
  const altered = { ...claim, identity: { ...claim.identity } };
  if (kind === "wrong epoch") altered.identity.leaseEpoch++;
  if (kind === "wrong worker") altered.workerId = "other";
  if (kind === "wrong session") altered.identity.sessionId = "other";
  const next = await f.event(run.id, kind === "duplicate" ? { kind: "started", ...claim } : { kind: "ended", ...altered, outcome: "succeeded", cleanup: "exited" });
  expect(next.revision).toBe(run.revision);
  expect(next.state.phase).toBe("running");
});

test("cancel stays stopping through unconfirmed cleanup and only exact owned exit permits terminal state", async () => {
  const f = await fixture(); await f.approve();
  let run = await f.start();
  run = await f.event(run.id, { kind: "claim", workerId: "worker", attemptId: "attempt", leaseMs: 30_000 });
  const claim = evidence(run);
  run = await f.host.withEnv(env => cancelAutomationRun(env, { caller: ANN, runId: run.id, expectedRevision: run.revision }));
  expect((await f.event(run.id, { kind: "ended", ...claim, outcome: "succeeded", cleanup: "unconfirmed" })).state.phase).toBe("stopping");
  run = await f.event(run.id, { kind: "exit_confirmed", ...claim });
  expect(run.state).toMatchObject({ phase: "finalizing", outcome: "cancelled" });
  run = await f.event(run.id, { kind: "finalized", ...claim });
  expect(run.state).toMatchObject({ phase: "terminal", outcome: "cancelled" });
  expect((await f.event(run.id, { kind: "ended", ...claim, outcome: "succeeded", cleanup: "exited" })).revision).toBe(run.revision);
});

test("revocation atomically stops the one authorized run without replay", async () => {
  const f = await fixture(); const grant = await f.approve();
  let run = await f.start();
  run = await f.event(run.id, { kind: "claim", workerId: "worker", attemptId: "attempt", leaseMs: 30_000 });
  await f.host.withEnv(env => revokeAutomationGrant(env, { caller: ANN, grantId: grant.id, expectedRevision: grant.revision }));
  const stored = await f.host.withEnv(env => getAutomationRun(env, { caller: ANN, runId: run.id }));
  expect(stored.state).toMatchObject({ phase: "stopping", reason: "grant_revoked" });
  expect((await f.start()).id).toBe(run.id);
});

test("trace grant requires a person and explicit sensitive capture authorization", async () => {
  const f = await fixture(true);
  const decide = { grantId: f.grant.id, expectedRevision: 1, decision: "approve" as const, allowSensitiveCapture: false };
  expect(await code(f.host.withEnv(env => decideAutomationGrant(env, { ...decide, caller: { ...ANN, kind: AiCallerKind.Service } })))).toBe(AiErrorCode.AutomationAuthorizationRequired);
  expect(await code(f.host.withEnv(env => decideAutomationGrant(env, { ...decide, caller: ANN })))).toBe(AiErrorCode.InvalidInput);
  const approved = await f.approve();
  expect(approved.state).toMatchObject({ kind: "approved", policy: { capture: { kind: "sensitive_trace", authorizationId: approved.id } } });
});

test("foreign session owner cannot read execution snapshots or grant decisions", async () => {
  const f = await fixture(); await f.approve(); const run = await f.start();
  expect(await code(f.host.withEnv(env => getAutomationRun(env, { caller: BOB, runId: run.id })))).toBe(AiErrorCode.AutomationResourceNotFound);
  expect(await code(f.host.withEnv(env => decideAutomationGrant(env, { caller: BOB, grantId: f.grant.id, expectedRevision: 1, decision: "approve", allowSensitiveCapture: false })))).toBe(AiErrorCode.AutomationResourceNotFound);
});

test("rollback hides run and grant facts and committed facts contain no source inputs or origins", async () => {
  const f = await fixture(); await f.approve();
  const bus = await f.host.bus(); const head = await bus.head();
  await expect(f.host.withEnv(async env => { await startAutomationRun(env, { caller: ANN, sessionId: f.session.id, requestId: "rollback", grantId: f.grant.id, inputs: f.input.inputs }, { runtimeBundleSha256: null }); throw new Error("rollback"); })).rejects.toThrow("rollback");
  expect((await bus.read(["**"], head, 200)).events.filter(e => e.type === EventType.AutomationRunChanged)).toEqual([]);
  const run = await f.start(null);
  expect((await bus.read(["**"], head, 200)).events.filter(e => e.type === EventType.AutomationRunChanged).map(e => e.data)).toEqual([{ session_id: f.session.id, run_id: run.id, revision: 1, phase: "terminal", tenant: "default", owner_id: ANN.id }]);
});

test("fixture executor finalizes hash-verified artifact through storage, REST download and explicit promotion", async () => {
  const f = await fixture(); await f.approve();
  const run = await f.start();
  const data = new TextEncoder().encode('{"fixture_result":true}');
  const executor = fixtureExecutor(f, data);
  const sdk = createClient({ baseUrl: f.url, token: "agha_ann_secret" });
  try {
    await executor.driver.sync(run.id);
    const request = await withTimeout(5, () => executor.entered.promise);
    await fixtureRunPhase(f, run.id, "running");
    executor.completed.resolve({ identity: request, outcome: "succeeded", cleanup: "exited", assertions: [{ title: "fixture assertion", outcome: "passed", durationMs: 1 }], logs: "", resultJson: null, artifacts: [{ artifactId: "result", kind: "result", name: "result.json", mediaType: "application/json", bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") }] });
    await fixtureRunPhase(f, run.id, "terminal");
    const manifest = await sdk.automation.artifacts.list({ runId: run.id });
    expect(manifest.items).toHaveLength(1);
    expect((await sdk.automation.runs.get({ runId: run.id })).report?.assertions[0]?.outcome).toBe("passed");
    expect(manifest.items[0]).not.toHaveProperty("blobKey");
    const artifact = manifest.items[0]!;
    const download = await sdk.automation.artifacts.read({ artifactId: artifact.id });
    expect(download.contentType).toBe("application/octet-stream");
    expect(await download.bytes()).toEqual(data);
    expect(await code(f.host.readAutomationArtifact({ caller: BOB, artifactId: artifact.id }))).toBe(AiErrorCode.AutomationResourceNotFound);
    expect(await sdk.automation.artifacts.promote({ artifactId: artifact.id })).toMatchObject({ sessionId: f.session.id, sha256: artifact.sha256 });
    expect(executor.released()).toBe(1);
    expect(executor.failures).toEqual([]);
  } finally { await executor.driver.stopOwned(); await sdk.close(); }
});

test.each(["recover", "revoke", "quota"] as const)("put-before-row %s preserves durable staging boundaries without executing again", async mode => {
  const f = await fixture(false, "default", 1); const grant = await f.approve();
  let run = await f.start();
  run = await f.event(run.id, { kind: "claim", workerId: "fixture_worker", attemptId: "artifact_attempt", leaseMs: 30_000 });
  const fence = evidence(run);
  await f.event(run.id, { kind: "ended", ...fence, outcome: "succeeded", cleanup: "exited" });
  const data = new TextEncoder().encode("recoverable fixture bytes");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const handle: ExecutorHandle = { identity: fence.identity, result: new Promise(() => {}), cancel: async () => ({ kind: "exited", identity: fence.identity }), releaseArtifacts: async () => ({ kind: "released", identity: fence.identity }), readArtifact: async () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(data); controller.close(); } }) };
  let crash = true;
  const service = new AutomationArtifactService(work => f.host.withEnv(env => {
    const repository = new Proxy(env.uow.automationArtifacts, { get(target, property) {
      if (property === "add" && crash) return async () => { crash = false; throw new Error("fixture crash before manifest row"); };
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    const uow = new Proxy(env.uow, { get(target, property) { return property === "automationArtifacts" ? repository : Reflect.get(target, property); } });
    return work({ ...env, uow });
  }));
  await expect(service.capture(run.id, fence.identity, handle, { artifactId: "recovery", kind: "result", name: "recovery.txt", mediaType: "text/plain", bytes: data.byteLength, sha256 }, AbortSignal.timeout(5000))).rejects.toThrow("fixture crash before manifest row");
  const writes = await f.host.withEnv(env => env.uow.automationArtifacts.pending(10));
  expect(writes).toHaveLength(1);
  const write = writes[0]!;
  expect(write.state.kind).toBe("stored");
  expect(write.stagedBytes).not.toBeNull();
  if (mode === "recover") {
    const artifact = await service.persist(write.id);
    expect((await f.host.readAutomationArtifact({ caller: ANN, artifactId: artifact.id })).data).toEqual(data);
    expect(await f.host.withEnv(async env => (await env.uow.automationArtifacts.write(write.id))?.stagedBytes)).toBeNull();
  } else if (mode === "revoke") {
    await f.host.withEnv(env => revokeAutomationGrant(env, { caller: ANN, grantId: grant.id, expectedRevision: grant.revision }));
    await service.reconcile(write.id);
    expect(await f.host.withEnv(async env => (await env.uow.automationArtifacts.write(write.id))?.state.kind)).toBe("cleaned");
    if (write.state.kind === "stored") expect(await f.host.withEnv(env => env.files!.head(write.tenant, write.state.kind === "stored" ? write.state.blobKey : ""))).toBeNull();
    expect((await f.host.listAutomationArtifacts({ caller: ANN, runId: run.id })).items).toEqual([]);
  } else {
    expect(await code(service.capture(run.id, fence.identity, handle, { artifactId: "second", kind: "result", name: "second.txt", mediaType: "text/plain", bytes: data.byteLength, sha256 }, AbortSignal.timeout(5000)))).toBe(AiErrorCode.InvalidInput);
    expect(await f.host.withEnv(async env => (await env.uow.automationArtifacts.pending(10)).length)).toBe(1);
  }
});

test("retry needs confirmed terminal cleanup and fresh explicit approval for identical pinned work", async () => {
  const f = await fixture(); await f.approve();
  let run = await f.start();
  const newGrant = await f.host.withEnv(env => requestAutomationGrant(env, { ...f.input, requestId: "retry_approval" }));
  await f.host.withEnv(env => decideAutomationGrant(env, { caller: ANN, grantId: newGrant.id, expectedRevision: 1, decision: "approve", allowSensitiveCapture: false }));
  const input = { caller: ANN, runId: run.id, requestId: "retry_request", grantId: newGrant.id, inputs: f.input.inputs };
  expect(await code(f.host.withEnv(env => retryAutomationRun(env, input, { runtimeBundleSha256: null })))).toBe(AiErrorCode.VersionConflict);
  run = await f.host.withEnv(env => cancelAutomationRun(env, { caller: ANN, runId: run.id, expectedRevision: run.revision }));
  const retry = await f.host.withEnv(env => retryAutomationRun(env, input, { runtimeBundleSha256: null }));
  expect(retry.id).not.toBe(run.id);
  expect(retry.retryOf).toBe(run.id);
  expect(retry.snapshot.sourceSha256).toBe(run.snapshot.sourceSha256);
  expect((await f.host.withEnv(env => retryAutomationRun(env, input, { runtimeBundleSha256: null }))).id).toBe(retry.id);
});

test("session deletion refuses owned active work and removes terminal execution authority", async () => {
  const f = await fixture(); await f.approve(); const run = await f.start();
  expect(await code(f.host.deleteSession({ caller: ANN, sessionId: f.session.id }))).toBe(AiErrorCode.VersionConflict);
  await f.host.withEnv(env => cancelAutomationRun(env, { caller: ANN, runId: run.id, expectedRevision: run.revision }));
  await f.host.deleteSession({ caller: ANN, sessionId: f.session.id });
  expect(await code(f.host.getAutomationRun({ caller: ANN, runId: run.id }))).toBe(AiErrorCode.AutomationResourceNotFound);
});

test("fixture cancellation stays stopping after unconfirmed receipt and reconciles exact exit", async () => {
  const f = await fixture(); await f.approve(); const run = await f.start();
  const executor = fixtureExecutor(f, new Uint8Array());
  try {
    await executor.driver.sync(run.id);
    await withTimeout(5, () => executor.entered.promise);
    const running = await fixtureRunPhase(f, run.id, "running");
    await f.host.withEnv(env => cancelAutomationRun(env, { caller: ANN, runId: run.id, expectedRevision: running.revision }));
    await executor.driver.sync(run.id);
    await Bun.sleep(30);
    expect((await f.host.getAutomationRun({ caller: ANN, runId: run.id })).state.phase).toBe("stopping");
    executor.exited();
    await executor.driver.sync(run.id);
    const terminal = await fixtureRunPhase(f, run.id, "terminal");
    expect(terminal.state).toMatchObject({ outcome: "cancelled" });
    expect(executor.released()).toBe(1);
  } finally { await executor.driver.stopOwned(); }
});

test("invalid artifact hash cannot create a manifest or turn fixture success into accepted success", async () => {
  const f = await fixture(); await f.approve(); const run = await f.start();
  const executor = fixtureExecutor(f, new TextEncoder().encode("wrong"));
  try {
    await executor.driver.sync(run.id); const request = await withTimeout(5, () => executor.entered.promise);
    await fixtureRunPhase(f, run.id, "running");
    executor.completed.resolve({ identity: request, outcome: "succeeded", cleanup: "exited", assertions: [], logs: "", resultJson: null, artifacts: [{ artifactId: "bad", kind: "result", name: "bad.json", mediaType: "application/json", bytes: 5, sha256: "b".repeat(64) }] });
    expect((await fixtureRunPhase(f, run.id, "terminal")).state).toMatchObject({ outcome: "failed", reason: "artifact_storage_failed" });
    expect((await f.host.listAutomationArtifacts({ caller: ANN, runId: run.id })).items).toEqual([]);
    expect(executor.released()).toBe(1);
  } finally { await executor.driver.stopOwned(); }
});

test("sensitive trace bytes require trace scope, person/admin authority and live capture consent; promotion is forbidden", async () => {
  const f = await fixture(true); const grant = await f.approve(); const run = await f.start();
  const data = new Uint8Array([80, 75, 3, 4]); // Synthetic archive signature, never a browser trace claim.
  const executor = fixtureExecutor(f, data);
  try {
    await executor.driver.sync(run.id); const request = await withTimeout(5, () => executor.entered.promise);
    await fixtureRunPhase(f, run.id, "running");
    executor.completed.resolve({ identity: request, outcome: "failed", cleanup: "exited", assertions: [{ title: "fixture failure", outcome: "failed", durationMs: 1 }], logs: "", resultJson: null, artifacts: [{ artifactId: "trace", kind: "trace", name: "trace.zip", mediaType: "application/zip", bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") }] });
    await fixtureRunPhase(f, run.id, "terminal");
    const artifact = (await f.host.listAutomationArtifacts({ caller: ANN, runId: run.id })).items[0]!;
    expect(await code(f.host.promoteAutomationArtifact({ caller: ANN, artifactId: artifact.id }))).toBe(AiErrorCode.AutomationAuthorizationRequired);
    const read = (scopes: string[], caller = ANN) => f.server.dispatch({ method: "automation.artifacts.read", caller: { caller, tenant: "default", scopes }, params: { artifact_id: artifact.id } });
    expect((await read([Scope.AutomationRead])).ok).toBe(false);
    const accepted = await read([Scope.AutomationRead, Scope.TracesRead]);
    expect(accepted.ok).toBe(true);
    if (accepted.ok && accepted.download) await accepted.download.stream.cancel();
    expect(await code(f.host.readAutomationArtifact({ caller: { ...ANN, kind: AiCallerKind.Service }, artifactId: artifact.id }))).toBe(AiErrorCode.AutomationAuthorizationRequired);
    await f.host.revokeAutomationGrant({ caller: ANN, grantId: grant.id, expectedRevision: grant.revision });
    expect(await code(f.host.readAutomationArtifact({ caller: ANN, artifactId: artifact.id }))).toBe(AiErrorCode.AutomationAuthorizationRequired);
  } finally { await executor.driver.stopOwned(); }
});

test("two trusted fixture drivers race one durable claim and only one invokes the executor", async () => {
  const f = await fixture(); await f.approve(); const run = await f.start();
  const first = fixtureExecutor(f, new Uint8Array()); const second = fixtureExecutor(f, new Uint8Array());
  try {
    await Promise.all([first.driver.sync(run.id), second.driver.sync(run.id)]);
    const running = await fixtureRunPhase(f, run.id, "running");
    expect(running.attemptSerial).toBe(1);
    expect(first.starts() + second.starts()).toBe(1);
    expect(running.state).toMatchObject({ attempt: { leaseEpoch: 1 } });
    // Both fixtures intentionally use one worker name; the durable attempt token still admits only one start.
    first.exited(); second.exited();
  } finally { await first.driver.stopOwned(); await second.driver.stopOwned(); }
});
