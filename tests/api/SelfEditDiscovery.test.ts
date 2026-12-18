import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createSelfEditDiscoveryBridge, SELF_EDIT_DISCOVERY_CAPABILITY_HEADER, SelfEditDiscoveryPrivatePath } from "@agent-harness/api";
import type { SelfEditDiscoveryRegistration } from "@agent-harness/api";
import { selfEditDeploymentId, withTimeout } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { ANN, cleanup, startServer } from "./Support";

// The server fixture opens a database and a bus; that takes longer than the 5 s default under load.
setDefaultTimeout(60_000);
afterEach(cleanup);
const directoryId = "a".repeat(48), deploymentId = selfEditDeploymentId(directoryId), capability = "b".repeat(64);
const registration = (): SelfEditDiscoveryRegistration => ({ scopeId: "c".repeat(64), capability, tenant: "default", deploymentId, deploymentDirectoryFileId: directoryId,
  dataDirectoryFileId: "d".repeat(48), sourceGeneration: 1, generation: 1, engineGeneration: 2, engine: { pid: 3, createdAt: "4" }, controllerGeneration: 1,
  controller: { pid: 5, createdAt: "6" }, configurationDigest: "e".repeat(64) });
async function fixture() {
  let bridge: ReturnType<typeof createSelfEditDiscoveryBridge> | undefined, available = true, nativeCurrent = true;
  const running = await startServer({}, { selfEditDiscovery: { handle: request => bridge?.handle(request) ?? Promise.resolve(null), revoke: () => bridge?.revoke() } });
  bridge = createSelfEditDiscoveryBridge({ host: running.host, available: () => available, assertNative: async () => nativeCurrent });
  const { session } = await running.host.createSession({ caller: ANN });
  const make = async (target = deploymentId, requestId = crypto.randomUUID()) => running.host.withEnv(env => new SelfEditJobsService({ ...env, redactor: env.redactor ?? undefined, tenant: running.host.tenant }).create(ANN, { requestId, sessionId: session.id,
    target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: target, deployedBuildId: "old" },
    authorization: { executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["bun", "--no-env-file", "test"], timeoutMs: 1000 }], worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" }));
  const request = (path: string, body: unknown, headers: Record<string, string> = { [SELF_EDIT_DISCOVERY_CAPABILITY_HEADER]: capability }) => fetch(running.url + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const install = () => bridge!.install(registration(), AbortSignal.timeout(3000));
  return { running, bridge, sessionId: session.id, make, request, install, availability: (value: boolean) => { available = value; }, native: (value: boolean) => { nativeCurrent = value; } };
}

test("bootstrap-only and ordinary wildcard credentials cannot use the metadata capability routes", async () => {
  const f = await fixture();
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).status).toBe(403);
  await f.install();
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 }, { authorization: "Bearer agha_ann_secret" })).status).toBe(403);
  f.native(false);
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).status).toBe(403);
});

test.each([{ limit: 0 }, { limit: 101 }, { tenant: "other" }, { deployment_id: "other" }, { session_id: "selected" }])("scan refuses invalid selector or bound: %j", async extra => {
  const f = await fixture(); await f.install();
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100, ...extra })).status).toBe(403);
});

test("fresh scan filters deployment and preserves the last raw row cursor through an empty page", async () => {
  const f = await fixture(); await f.install();
  const owned = await f.make(), foreign = await f.make("other-deployment");
  const sorted = [owned, foreign].sort((a, b) => a.jobId.localeCompare(b.jobId));
  const foreignIndex = sorted.findIndex(row => row.jobId === foreign.jobId);
  const empty = await (await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: foreignIndex === 0 ? null : sorted[foreignIndex - 1]!.jobId, limit: 1 })).json();
  expect(empty).toMatchObject({ jobs: [], complete: false, next_job_id: foreign.jobId });
  const first = await (await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).json() as { jobs: { job_id: string }[] };
  expect(first.jobs.map((row: { job_id: string }) => row.job_id)).toEqual([owned.jobId]);
  await f.make();
  const second = await (await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).json() as { jobs: { job_id: string }[] };
  expect(second.jobs).toHaveLength(2);
  expect(JSON.stringify(second)).not.toContain("base_checkout");
  expect(JSON.stringify(second)).not.toContain(capability);
});

test("transactional stream replays after scan cursor and omits rollback and foreign deployment events", async () => {
  const f = await fixture(); await f.install();
  const page = await (await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).json() as { cursor: number };
  let rolledBackId = "";
  await f.running.host.withEnv(async env => {
    const job = await new SelfEditJobsService({ ...env, redactor: env.redactor ?? undefined, tenant: f.running.host.tenant }).create(ANN, { requestId: "rollback", sessionId: f.sessionId,
      target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId, deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["bun"], timeoutMs: 1000 }], worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
    rolledBackId = job.jobId;
    throw Error("fixture_rollback");
  }).catch(() => undefined);
  await f.make("foreign"); const committed = await f.make();
  const response = await f.request(SelfEditDiscoveryPrivatePath.Events, { after: page.cursor });
  const reader = response.body!.getReader();
  const read = await withTimeout(3, () => reader.read());
  const event = JSON.parse(new TextDecoder().decode(read.value).trim());
  expect(event.job).toEqual({ job_id: committed.jobId, session_id: committed.sessionId, attempt: 1, revision: 0, phase: "requested" });
  expect(event.cursor).toBeGreaterThan(page.cursor);
  expect(JSON.stringify(event)).not.toContain(rolledBackId);
  await reader.cancel();
});

test("native revocation interrupts an idle iterator and cleans up its StoredBus subscription", async () => {
  const f = await fixture(); await f.install();
  const bus = await f.running.host.bus(), subscribe = bus.subscribe.bind(bus);
  let opened = 0, closed = 0;
  // Count only the stream of this request: the host runs other subscribers on the same bus.
  bus.subscribe = async function* (filter, options) { const ours = filter.includes(EventType.SelfEditJobChanged); if (ours) opened++; try { yield* subscribe(filter, options); } finally { if (ours) closed++; } };
  const pending = f.request(SelfEditDiscoveryPrivatePath.Events, { after: await bus.head() }).then(response => response.body!.getReader().read());
  const settled = Promise.allSettled([pending]);
  await withTimeout(3, async () => { while (opened === 0) await Bun.sleep(1); });
  f.bridge.revoke();
  const ended = (await settled)[0]!;
  expect(ended.status === "rejected" || ended.value.done).toBe(true);
  await withTimeout(3, async () => { while (closed === 0) await Bun.sleep(1); });
  expect(closed).toBe(1);
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).status).toBe(403);
});

test("scope rotation refuses an already available event before the stream consumer pulls it", async () => {
  const f = await fixture(); await f.install(); const after = await (await f.running.host.bus()).head(); await f.make();
  const response = await f.bridge.handle(new Request(f.running.url + SelfEditDiscoveryPrivatePath.Events, { method: "POST", headers: { [SELF_EDIT_DISCOVERY_CAPABILITY_HEADER]: capability, "content-type": "application/json" }, body: JSON.stringify({ after }) }));
  f.bridge.revoke();
  const settled = await Promise.allSettled([response!.body!.getReader().read()]);
  const ended = settled[0]!;
  expect(ended.status === "rejected" || ended.value.done).toBe(true);
});

test("probation and normal server shutdown revoke metadata availability without retaining the iterator", async () => {
  const f = await fixture(); await f.install(); f.availability(false);
  expect((await f.request(SelfEditDiscoveryPrivatePath.Scan, { after_job_id: null, limit: 100 })).status).toBe(403);
  f.availability(true);
  const pending = f.request(SelfEditDiscoveryPrivatePath.Events, { after: await (await f.running.host.bus()).head() }).then(response => response.body!.getReader().read());
  const settled = Promise.allSettled([pending]);
  await Bun.sleep(20);
  await withTimeout(5, () => f.running.server.stop());
  const ended = (await settled)[0]!;
  expect(ended.status === "rejected" || ended.value.done).toBe(true);
});

test("installed() exposes a secret-free currentness view that follows install and revoke", async () => {
  const f = await fixture();
  expect(f.bridge.installed()).toBeNull();
  await f.install();
  const view = f.bridge.installed();
  expect(view).toMatchObject({ scopeId: registration().scopeId, generation: 1 });
  expect(JSON.stringify(view)).not.toContain(capability);
  f.bridge.revoke();
  expect(f.bridge.installed()).toBeNull();
});

test("bridge digests equal the Driver capability contract digests", async () => {
  const { capabilityRefOf, registrationDigestOf } = await import("../../scripts/selfedit/DriverCapability");
  const f = await fixture(); await f.install();
  expect(f.bridge.installed()).toEqual({ scopeId: registration().scopeId, generation: 1, capabilityRef: capabilityRefOf(capability), registrationDigest: registrationDigestOf(registration()) });
});
