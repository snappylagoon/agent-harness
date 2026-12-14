import { afterEach, expect, test } from "bun:test";
import { MemoryBus, EventType, isBusGap } from "@agent-harness/event-bus";
import { AiCallerKind, SelfEditParentPolicyState, SelfEditPhase as P, selfEditDeploymentId, selfEditDiscoveryHintOf, selfEditDiscoveryHintSchema } from "@agent-harness/core";
import type { SelfEditIdentity, SelfEditJob, SelfEditState } from "@agent-harness/core";
import { SelfEditUsageState, SelfEditUsageUnavailable } from "@agent-harness/sessions/selfedit/Usage";
import { startSelfEditDriver, driverJobFence, runSwapWithPrior, SelfEditDriverState as S } from "../../scripts/selfedit/Driver";
import type { SelfEditDriver, SelfEditDriverPorts, DriverCanonicalRead, DriverEffectReceipt, DriverAdmissionReceipt, DriverTerminalPublication } from "../../scripts/selfedit/Driver";
import { startFullSelfEditDriver, runFullSelfEditDriver } from "../../scripts/selfedit/DriverEntry";
import { driverRuntimeCompletionSchema } from "../../scripts/selfedit/DriverRuntime";
import { until } from "../event-bus/StoreSupport";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";

// Simulated trusted ports test orchestration only. These refs/identities make no native acceptance claim.
const owners = new Set<SelfEditDriver>();
afterEach(async () => { for (const owner of owners) await owner.close().catch(() => undefined); owners.clear(); });
const ref = (name: string) => ({ path: `C:/driver-fixture/${name}.json`, digest: "a".repeat(64) });
const deploymentId = selfEditDeploymentId("d".repeat(48));
const identity = (jobId: string): SelfEditIdentity => ({ jobId, requestId: jobId, tenant: "tenant", callerId: "person", callerKind: AiCallerKind.User,
  sessionId: `session-${jobId}`, issueId: null, target: { repoIdentity: "repo", baseCheckout: "base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId, deployedBuildId: "old" },
  authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: false, localMerge: true, restart: true, commands: [{ purpose: "gate", argv: ["git", "status"], timeoutMs: 1000 }] },
  parentPolicy: { state: SelfEditParentPolicyState.Uncaptured }, deadline: new Date(Date.now() + 60000).toISOString(), attempt: 1, revision: 1, leaseGeneration: 1, leaseReceiptId: "lease", appliedEventIds: [] });
const binding = { childSessionId: "child", childTurnId: "child-turn", parentTurnId: "parent", parentCallId: "call", projectId: "project", workspaceId: "workspace", issueId: "issue" };
const source = { workspace: { workspaceId: "workspace", rootPath: "worktree", branch: "candidate", receiptId: "workspace" }, candidateSha: "b".repeat(40), builder: binding, reviewer: binding,
  integrationBaseSha: "a".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), trialWorkspace: { workspaceId: "trial", rootPath: "trial", branch: null, receiptId: "trial" },
  proofId: "proof", reviewId: "review", artifactDigest: "e".repeat(64), expiresAt: new Date(Date.now() + 60000).toISOString(), finalReviewer: binding, sourceIntentId: "source", sourceMergeReceiptId: "merge" };
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

function fixture(ids = ["job"]) {
  const bus = new MemoryBus(), jobs = new Map<string, SelfEditJob>(ids.map(id => [id, { ...identity(id), phase: P.Requested }]));
  const stage = new Map<string, "catch_up" | "release" | "publish" | "done">(), committed = new Map<string, DriverCanonicalRead>(), admissions = new Map<string, DriverAdmissionReceipt>();
  const trace: string[] = [], publications: DriverTerminalPublication[] = [];
  const move = (id: string, state: SelfEditState, attempt = jobs.get(id)!.attempt) => {
    const current = jobs.get(id)!; const job: SelfEditJob = { ...identity(id), ...state, revision: current.revision + 1, attempt }; jobs.set(id, job); return job;
  };
  const put = async (id: string) => { const hint = selfEditDiscoveryHintOf(jobs.get(id)!); await bus.publish({ type: EventType.SelfEditJobChanged, subject: id, source: "host", data: { ...hint } }); };
  const read = (id: string, kind: "job_read" | "runtime_committed" = "job_read"): DriverCanonicalRead => {
    const job = structuredClone(jobs.get(id)!), name = `${id}-${job.attempt}-${job.revision}-${kind}`, result = ref(`${name}-result`), reference = ref(name);
    const completion = driverRuntimeCompletionSchema.parse({ version: 1, kind, snapshot: { jobId: id, sessionId: job.sessionId, tenant: job.tenant, attempt: job.attempt,
      revision: job.revision, leaseGeneration: job.leaseGeneration, phase: job.phase, target: { deploymentId } }, process: { pid: 11, createdAt: "111" },
      operation: { jobId: id, sessionId: job.sessionId, attempt: job.attempt, operationId: "operation", jobName: "Local\\selfedit-operation", processId: 11, creationTime: "111", exitCode: 0, activeProcesses: 0, timedOut: false, durationMs: 1 },
      references: { manifest: ref("manifest"), envelope: ref("envelope"), intent: ref("intent"), nativeReceipt: ref("native"), result } });
    return { job, completion, reference, terminalUsage: { state: SelfEditUsageState.Unavailable, reason: SelfEditUsageUnavailable.Unpriced } };
  };
  const offer = (job: SelfEditJob): ManagedDesktopOffer => ({ version: 1, clientTier: "desktop", owner: { pid: 1, createdAt: "1" }, sourceGeneration: 1, leaseGeneration: 1,
    connectionRef: "connection", generation: 2, process: { pid: 2, createdAt: "2" }, artifactDigest: "e".repeat(64), buildId: "build",
    context: { kind: "job", jobId: job.jobId, attempt: job.attempt, supervisorReceiptId: "supervisor", sessionId: job.sessionId, cursor: 1, turnIds: [], approvalIds: [] } });
  const settled = (value: DriverCanonicalRead): DriverEffectReceipt => ({ fence: driverJobFence(value.job), evidence: ref("effect"), outcome: "settled" });
  const ports: SelfEditDriverPorts = {
    execution: { kind: "self_edit", configuration: ref("config"), sourceWorker: ref("source"), runtimeWorker: ref("manifest"), storageWorker: ref("storage") },
    scope: { tenant: "tenant", deploymentId },
    discovery: {
      async scan() { return { cursor: await bus.head(), complete: true, nextJobId: null, jobs: [...jobs.values()].map(selfEditDiscoveryHintOf) }; },
      async *subscribe({ after, signal }) { for await (const event of bus.subscribe([EventType.SelfEditJobChanged], { after, signal })) {
        if (isBusGap(event)) yield event; else yield { cursor: event.seq, job: selfEditDiscoveryHintSchema.parse(event.data) };
      } },
    },
    async assertScope() {},
    async readCanonical(id) { await Bun.sleep(0); return read(id); },
    async recover(value) {
      const job = value.job, current = stage.get(job.jobId);
      if (current === "done") return { kind: "none" };
      if (current === "catch_up") return { kind: "catch_up", offer: offer(job), journal: ref("journal") };
      if (current === "release") return { kind: "release", offer: offer(job), committed: committed.get(job.jobId)! };
      if (current === "publish") return { kind: "publish", admission: admissions.get(job.jobId)! };
      if (job.phase === P.Requested) return { kind: "source" };
      if (job.phase === P.Cancelling) return { kind: "cancel" };
      if (job.phase === P.Handoff) return { kind: "swap" };
      return { kind: "none" };
    },
    async source(value) { trace.push(`source:${value.job.jobId}`); move(value.job.jobId, { phase: P.Handoff, source }); return settled(value); },
    async cancel(value) {
      trace.push(`cancel:${value.job.jobId}`); const job = move(value.job.jobId, { phase: P.Cancelled, sourceMerged: false, resultReceiptId: "cancelled" });
      admissions.set(job.jobId, { kind: "unchanged", fence: driverJobFence(job), evidence: ref("unchanged-admission") }); stage.set(job.jobId, "publish"); return settled(value);
    },
    async swap(value) { trace.push(`swap:${value.job.jobId}`); stage.set(value.job.jobId, "catch_up"); return settled(value); },
    prior: {
      async capturePrior(scope) { trace.push(`capture:${scope.jobId}`); return { kind: "captured", snapshotId: "b".repeat(64) }; },
      async assertPriorUnchanged() { trace.push("assert_prior"); return { kind: "unavailable" }; },
    },
    async catchUp(value) {
      trace.push(`catch_up:${value.job.jobId}`); move(value.job.jobId, { phase: P.Completed, sourceMerged: true, resultReceiptId: "supervisor:receipt:12" });
      const result = read(value.job.jobId, "runtime_committed"); committed.set(value.job.jobId, result); stage.set(value.job.jobId, "release"); return result;
    },
    async assertStopped(value) { trace.push(`stop:${value.job.jobId}`); return { fence: driverJobFence(value.job), runtime: value.reference, evidence: ref("stopped") }; },
    async release(value, plan) {
      trace.push(`release:${value.job.jobId}`); const result: DriverAdmissionReceipt = { kind: "released", fence: driverJobFence(value.job), commit: plan.committed.reference, evidence: ref("release") };
      admissions.set(value.job.jobId, result); stage.set(value.job.jobId, "publish"); return result;
    },
    async publish(value) { trace.push(`publish:${value.fence.jobId}`); publications.push(structuredClone(value)); stage.set(value.fence.jobId, "done"); return ref("terminal"); },
    async close() { trace.push("close"); },
  };
  const start = async () => { const driver = await startSelfEditDriver(ports); owners.add(driver); return driver; };
  return { ports, jobs, trace, publications, stage, committed, admissions, move, put, read, offer, settled, start };
}

test("full Driver serializes Source through release and publishes unchanged unavailable terminal cost with exact receipt links", async () => {
  const f = fixture(), owner = await f.start(); await owner.idle();
  expect(f.trace).toEqual(["source:job", "capture:job", "swap:job", "catch_up:job", "stop:job", "release:job", "stop:job", "publish:job"]);
  expect(f.publications[0]).toMatchObject({ phase: P.Completed, terminalUsage: { state: "unavailable", reason: "unpriced_usage" }, admission: { kind: "released" } });
  expect(f.publications[0]!.runtime).toEqual(f.publications[0]!.stopped.runtime);
  expect(owner.state).toBe(S.Running);
});

test("a canonical cancellation during recovery discards the stale Source plan before effects", async () => {
  const f = fixture(), recover = f.ports.recover; let changed = false;
  f.ports.recover = async (read, signal) => {
    const plan = await recover(read, signal);
    if (!changed) { changed = true; f.move("job", { phase: P.Cancelling, checkpoint: { phase: P.Requested } }); }
    return plan;
  };
  const owner = await f.start(); await owner.idle();
  expect(f.trace).toEqual(["cancel:job", "stop:job", "publish:job"]);
});

test("startup hint attempt is only a read lower bound and the next fence uses the canonical attempt", async () => {
  const f = fixture(), oldHint = selfEditDiscoveryHintOf(f.jobs.get("job")!);
  f.move("job", { phase: P.Requested }, 2);
  f.ports.discovery.scan = async () => ({ cursor: 0, complete: true, nextJobId: null, jobs: [oldHint] });
  const originalRead = f.ports.readCanonical, attempts: number[] = [];
  f.ports.readCanonical = async (id, signal, request) => { attempts.push(request.attempt); return originalRead(id, signal, request); };
  const owner = await f.start(); await owner.idle();
  expect(attempts.slice(0, 2)).toEqual([1, 2]);
  expect(f.publications[0]!.fence.attempt).toBe(2);
});

test("cancellation retains the deployment queue slot until the active Source owner actually settles", async () => {
  const f = fixture(["a", "b"]), entered = deferred(), settle = deferred(); let aborted = false;
  const sourcePort = f.ports.source;
  f.ports.source = async (read, signal) => {
    if (read.job.jobId !== "a") return sourcePort(read, signal);
    f.trace.push("source:a"); signal.addEventListener("abort", () => { aborted = true; }, { once: true }); entered.resolve();
    await settle.promise; f.trace.push("source:a-stopped"); return { ...f.settled(read), outcome: "cancelled" };
  };
  const owner = await f.start(); await entered.promise;
  f.move("a", { phase: P.Cancelling, checkpoint: { phase: P.Requested } }); await f.put("a"); await until(() => aborted);
  expect(f.trace).toEqual(["source:a"]);
  settle.resolve(); await owner.idle();
  expect(f.trace.indexOf("source:b")).toBeGreaterThan(f.trace.indexOf("source:a-stopped"));
  expect(f.trace).toContain("cancel:a");
});

test("higher-attempt retry invalidation waits for the old worker and reuses recovery rather than overlapping launches", async () => {
  const f = fixture(), entered = deferred(), settle = deferred(), sourcePort = f.ports.source; let first = true, aborted = false;
  f.ports.source = async (read, signal) => {
    if (!first) return sourcePort(read, signal); first = false;
    signal.addEventListener("abort", () => { aborted = true; }, { once: true }); f.trace.push("old-source"); entered.resolve();
    await settle.promise; f.trace.push("old-stopped"); return { ...f.settled(read), outcome: "cancelled" };
  };
  const owner = await f.start(); await entered.promise; f.move("job", { phase: P.Requested }, 2); await f.put("job"); await until(() => aborted);
  expect(f.trace).toEqual(["old-source"]); settle.resolve(); await owner.idle();
  expect(f.trace.slice(0, 3)).toEqual(["old-source", "old-stopped", "source:job"]);
  expect(f.publications[0]!.fence.attempt).toBe(2);
});

test("rehydration at committed catch-up releases once and does not repeat Source or swap", async () => {
  const f = fixture(); f.move("job", { phase: P.Completed, sourceMerged: true, resultReceiptId: "supervisor:receipt:12" });
  f.committed.set("job", f.read("job", "runtime_committed")); f.stage.set("job", "release");
  const first = await f.start(); await first.idle(); await first.close();
  const second = await f.start(); await second.idle(); await f.put("job"); await Bun.sleep(5); await second.idle();
  expect(f.trace.filter(value => !value.startsWith("stop") && value !== "close")).toEqual(["release:job", "publish:job"]);
});

test.each(["unknown_recovery", "foreign_read", "stale_transport", "wrong_manifest", "lost_scope", "expired_source", "wrong_effect_receipt", "no_progress"])("full Driver refuses %s without publication", async fault => {
  const f = fixture();
  if (fault === "unknown_recovery") f.ports.recover = async () => ({ kind: "unknown" });
  if (fault === "foreign_read") f.ports.readCanonical = async id => { await Bun.sleep(0); const read = f.read(id); return { ...read, job: { ...read.job, tenant: "other" } }; };
  if (fault === "stale_transport") f.ports.readCanonical = async id => { await Bun.sleep(0); const read = f.read(id); read.completion.snapshot.revision--; return read; };
  if (fault === "wrong_manifest") f.ports.readCanonical = async id => { await Bun.sleep(0); const read = f.read(id); read.completion.references.manifest = ref("foreign-manifest"); return read; };
  if (fault === "lost_scope") { let checks = 0; f.ports.assertScope = async () => { if (++checks === 3) throw new Error("private_scope_canary"); }; }
  if (fault === "expired_source") f.jobs.set("job", { ...f.jobs.get("job")!, deadline: new Date(Date.now() - 1).toISOString() });
  if (fault === "wrong_effect_receipt") f.ports.source = async read => ({ ...f.settled(read), fence: { ...driverJobFence(read.job), revision: 999 } });
  if (fault === "no_progress") f.ports.source = async read => { f.trace.push("source-once"); return f.settled(read); };
  const owner = await f.start(); await until(() => owner.state === S.Failed); await expect(owner.idle()).rejects.toThrow("self_edit_driver_unconfirmed");
  expect(f.publications).toEqual([]);
  if (fault === "no_progress") expect(f.trace).toEqual(["source-once"]);
});

test.each(["wrong_commit", "wrong_offer", "wrong_stop", "wrong_release", "release_refusal"])("terminal %s cannot publish a completion", async fault => {
  const f = fixture(); f.move("job", { phase: P.Completed, sourceMerged: true, resultReceiptId: "supervisor:receipt:12" });
  const committed = f.read("job", fault === "wrong_commit" ? "job_read" : "runtime_committed"); f.committed.set("job", committed); f.stage.set("job", "release");
  if (fault === "wrong_offer") f.ports.recover = async read => ({ kind: "release", offer: { ...f.offer(read.job), context: { kind: "bootstrap" } }, committed });
  if (fault === "wrong_stop") f.ports.assertStopped = async read => ({ fence: driverJobFence(read.job), runtime: ref("prior-reader"), evidence: ref("stopped") });
  if (fault === "wrong_release") f.ports.release = async read => ({ kind: "released", fence: driverJobFence(read.job), commit: ref("prior-commit"), evidence: ref("release") });
  if (fault === "release_refusal") f.ports.release = async () => { throw new Error("private_native_diagnostic_canary"); };
  const owner = await f.start(); await until(() => owner.state === S.Failed); await expect(owner.idle()).rejects.toThrow("self_edit_driver_unconfirmed");
  expect(f.publications).toEqual([]);
});

test("close waits for the running owner, drops queued jobs and closes discovery and native resources once", async () => {
  const f = fixture(["a", "b"]), entered = deferred(), settle = deferred();
  f.ports.source = async read => { entered.resolve(); await settle.promise; f.trace.push("stopped"); return { ...f.settled(read), outcome: "cancelled" }; };
  const owner = await f.start(); await entered.promise;
  let closed = false; const closing = owner.close().then(() => { closed = true; }); await Bun.sleep(2);
  expect(closed).toBe(false); expect(owner.state).toBe(S.Closing); settle.resolve(); await closing; await owner.close();
  expect(f.trace).toEqual(["stopped", "close"]); expect(owner.state).toBe(S.Closed);
});

test("discovery cleanup failure still attempts native cleanup and leaves close explicitly unconfirmed", async () => {
  const f = fixture([]); let cleanup = 0;
  f.ports.discovery.subscribe = async function* ({ signal }) {
    try { await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true })); }
    finally { throw new Error("private_iterator_canary"); }
  };
  f.ports.close = async () => { cleanup++; };
  const owner = await f.start(); await expect(owner.close()).rejects.toThrow("self_edit_driver_close_unconfirmed");
  await expect(owner.close()).rejects.toThrow("self_edit_driver_close_unconfirmed"); expect(cleanup).toBe(1); expect(owner.state).toBe(S.Failed);
});

test("full entry stays unavailable without native insertion and never upgrades bootstrap-only registration", async () => {
  await expect(startFullSelfEditDriver({ execution: { kind: "bootstrap_only" } })).rejects.toThrow("self_edit_driver_execution_disabled");
  await expect(startFullSelfEditDriver({ execution: { kind: "self_edit", configuration: ref("config"), sourceWorker: ref("source"), runtimeWorker: ref("runtime"), storageWorker: ref("storage") } }))
    .rejects.toThrow("self_edit_driver_native_adapter_unavailable");
  const f = fixture();
  await expect(startFullSelfEditDriver({ execution: { ...f.ports.execution, runtimeWorker: ref("foreign-runtime") }, ports: f.ports }))
    .rejects.toThrow("self_edit_driver_registration_mismatch");
  expect(f.trace).toEqual([]);
});

test("entry lifetime observes failure without polling and always closes the native resource owner", async () => {
  const f = fixture(); f.ports.recover = async () => ({ kind: "unknown" });
  await expect(runFullSelfEditDriver({ execution: f.ports.execution, ports: f.ports })).rejects.toThrow("self_edit_driver_unconfirmed");
  expect(f.trace).toEqual(["close"]);
});

test("close during a pending canonical reader waits for its valid completion and starts no effect", async () => {
  const f = fixture(), entered = deferred(), settle = deferred();
  f.ports.readCanonical = async id => { entered.resolve(); await settle.promise; return f.read(id); };
  const owner = await f.start(); await entered.promise;
  const closing = owner.close(); let ended = false; void owner.done.then(() => { ended = true; }); await Bun.sleep(2);
  expect(ended).toBe(false); settle.resolve(); await closing; await owner.done;
  expect(f.trace).toEqual(["close"]); expect(owner.state).toBe(S.Closed);
});

test("terminal publication preserves an exact priced decimal and journal sequences without repricing", async () => {
  const f = fixture(), readPort = f.ports.readCanonical, costUsd = "9007199254740993.200000000000000002";
  f.ports.readCanonical = async (id, signal, attempt) => {
    const read = await readPort(id, signal, attempt);
    return { ...read, terminalUsage: { state: "priced", scope: "terminal", costUsd, totals: { messages: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedMessages: 0, costUsd },
      turnIds: ["parent"], turnSequences: [{ turnId: "parent", seq: 9 }] } };
  };
  const owner = await f.start(); await owner.idle();
  expect(f.publications[0]!.terminalUsage).toMatchObject({ state: "priced", costUsd, turnSequences: [{ turnId: "parent", seq: 9 }] });
});

test("a private publication failure never marks the durable owner published or retries automatically", async () => {
  const f = fixture(); let writes = 0;
  f.ports.publish = async () => { writes++; throw new Error("private_publish_canary"); };
  const owner = await f.start(); await until(() => owner.state === S.Failed); await expect(owner.done).rejects.toThrow("self_edit_driver_unconfirmed");
  expect(writes).toBe(1); expect(f.stage.get("job")).toBe("publish"); expect(f.publications).toEqual([]);
});

test("queue overflow refuses explicitly instead of dropping a job or freeing an active worker", async () => {
  const f = fixture(), entered = deferred(), settle = deferred();
  f.ports.source = async read => { f.trace.push("source"); entered.resolve(); await settle.promise; return { ...f.settled(read), outcome: "cancelled" }; };
  const owner = await f.start(); await entered.promise;
  for (let index = 0; index < 129; index++) { const id = `queued-${index}`; f.jobs.set(id, { ...identity(id), phase: P.Requested }); await f.put(id); }
  await until(() => owner.state === S.Failed); expect(f.trace).toEqual(["source"]); settle.resolve();
  await expect(owner.done).rejects.toThrow("self_edit_driver_unconfirmed"); await owner.close(); expect(f.publications).toEqual([]);
});

test("native cleanup rejection preserves a failed close after subscription cleanup and is screened on duplicate close", async () => {
  const f = fixture([]), subscribe = f.ports.discovery.subscribe; let subscriptionClosed = false, calls = 0;
  f.ports.discovery.subscribe = async function* (input) { try { yield* subscribe(input); } finally { subscriptionClosed = true; } };
  f.ports.close = async () => { calls++; expect(subscriptionClosed).toBe(true); throw new Error("private_native_close_canary"); };
  const owner = await f.start();
  await expect(owner.close()).rejects.toThrow("self_edit_driver_close_unconfirmed"); await expect(owner.close()).rejects.toThrow("self_edit_driver_close_unconfirmed");
  expect(calls).toBe(1); expect(owner.state).toBe(S.Failed);
});

const proc = { pid: 3, createdAt: "123456" }, priorOwner = { pid: 1, createdAt: "123450" };
const unchangedProof = (scope: { jobId: string; attempt: number; deploymentId: string }, snapshotId: string) => ({ kind: "unchanged", snapshotId, ...scope,
  lease: { owner: priorOwner, sourceGeneration: 2, generation: 2 }, controller: { launchId: "controller", generation: 1, process: { pid: 2, createdAt: "123455" } },
  engine: { launchId: "prior", connectionRef: "prior-ref", generation: 1, process: proc, buildId: "baseline", artifactDigest: "c".repeat(64) },
  offer: { version: 1, clientTier: "desktop", owner: priorOwner, sourceGeneration: 1, leaseGeneration: 1, connectionRef: "prior-ref", generation: 1, process: proc, buildId: "baseline",
    artifactDigest: "c".repeat(64), context: { kind: "bootstrap" } } });

test.each(["settled", "cancelled_unchanged", "capture_unavailable", "assert_unavailable", "other_attempt", "other_snapshot", "other_deployment", "capture_malformed"])("prior-engine guard: %s", async fault => {
  const f = fixture(), read = f.read("job"), calls: string[] = [], snapshot = "b".repeat(64);
  const scope = { jobId: read.job.jobId, attempt: read.job.attempt, deploymentId: read.job.target.deploymentId };
  const ports = { swap: async (value: DriverCanonicalRead) => { calls.push("swap"); return { ...f.settled(value), outcome: fault === "settled" ? "settled" as const : "cancelled" as const }; },
    prior: {
      capturePrior: async () => { calls.push("capture"); return (fault === "capture_unavailable" ? { kind: "unavailable" } : fault === "capture_malformed" ? { kind: "captured", snapshotId: "x" } : { kind: "captured", snapshotId: snapshot }) as never; },
      assertPriorUnchanged: async (request: { snapshotId: string }) => { calls.push("assert"); expect(request).toEqual({ ...scope, snapshotId: snapshot });
        if (fault === "assert_unavailable") return { kind: "unavailable" } as never;
        const proof = unchangedProof(fault === "other_attempt" ? { ...scope, attempt: 2 } : fault === "other_deployment" ? { ...scope, deploymentId: "deployment:other" } : scope,
          fault === "other_snapshot" ? "d".repeat(64) : snapshot);
        return proof as never; },
    } };
  const run = runSwapWithPrior(ports, read, new AbortController().signal);
  if (fault === "settled" || fault === "cancelled_unchanged") { expect((await run).outcome).toBe(fault === "settled" ? "settled" : "cancelled"); expect(calls).toEqual(fault === "settled" ? ["capture", "swap"] : ["capture", "swap", "assert"]); return; }
  await expect(run).rejects.toThrow();
  expect(calls).toEqual(fault.startsWith("capture") ? ["capture"] : ["capture", "swap", "assert"]);
});
