/** One DB-free deployment queue. Canonical jobs, native custody and durable effect facts retain their existing owners. */
import { isDeepStrictEqual } from "node:util";
import { SelfEditPhase as P, selfEditCallerOf, selfEditDiscoveryHintSchema } from "@agent-harness/core";
import type { SelfEditJob, SelfEditDiscoveryHint } from "@agent-harness/core";
import { withTimeout } from "@agent-harness/core/Async";
import type { SelfEditTerminalUsageResult } from "@agent-harness/sessions/selfedit/Usage";
import { discoverSelfEditJobs } from "./DriverDiscovery";
import type { SelfEditDriverDiscovery, SelfEditDriverDiscoveryPorts } from "./DriverDiscovery";
import { driverRuntimeCompletionSchema } from "./DriverRuntime";
import type { DriverRuntimeCompletion } from "./DriverRuntime";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { sourceWorkerFileReferenceSchema } from "./SourceWorker";
import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { ManagedPriorKind, managedPriorAssertionSchema, managedPriorCaptureSchema } from "./PriorContract";
import type { ManagedPriorAssertionRequest, ManagedPriorAssertionResult, ManagedPriorCaptureResult, ManagedPriorScope } from "./PriorContract";

type Reference = { path: string; digest: string };
export type DriverJobFence = Pick<SelfEditJob, "tenant" | "jobId" | "sessionId" | "attempt" | "revision" | "leaseGeneration"> & { deploymentId: string };
export type DriverReadRequest = Pick<SelfEditJob, "sessionId" | "attempt">;
/** Domain-owned canonical read, never a cast of the DriverRuntime transport projection. */
export interface DriverCanonicalRead {
  readonly job: SelfEditJob;
  readonly terminalUsage: SelfEditTerminalUsageResult;
  readonly completion: DriverRuntimeCompletion;
  readonly reference: Reference;
}
export interface DriverEffectReceipt { readonly fence: DriverJobFence; readonly evidence: Reference; readonly outcome: "settled" | "cancelled" }
export interface DriverStoppedReceipt { readonly fence: DriverJobFence; readonly runtime: Reference; readonly evidence: Reference }
export type DriverAdmissionReceipt = { readonly kind: "released"; readonly fence: DriverJobFence; readonly commit: Reference; readonly evidence: Reference }
  | { readonly kind: "unchanged"; readonly fence: DriverJobFence; readonly evidence: Reference };
export const SelfEditDriverAction = { None: "none", Unknown: "unknown", Source: "source", Cancel: "cancel", Swap: "swap", CatchUp: "catch_up", Release: "release", Publish: "publish" } as const;
/** Read-only reconciliation of existing durable facts. Unknown never authorizes another launch or release. */
export type DriverRecovery = { readonly kind: typeof SelfEditDriverAction.None } | { readonly kind: typeof SelfEditDriverAction.Unknown }
  | { readonly kind: typeof SelfEditDriverAction.Source } | { readonly kind: typeof SelfEditDriverAction.Cancel } | { readonly kind: typeof SelfEditDriverAction.Swap }
  | { readonly kind: typeof SelfEditDriverAction.CatchUp; readonly offer: ManagedDesktopOffer; readonly journal: Reference }
  | { readonly kind: typeof SelfEditDriverAction.Release; readonly offer: ManagedDesktopOffer; readonly committed: DriverCanonicalRead }
  | { readonly kind: typeof SelfEditDriverAction.Publish; readonly admission: DriverAdmissionReceipt };
export interface DriverTerminalPublication {
  readonly fence: DriverJobFence;
  readonly phase: typeof P.Completed | typeof P.RolledBack | typeof P.Cancelled;
  readonly resultReceiptId: string;
  readonly terminalUsage: SelfEditTerminalUsageResult;
  readonly runtime: Reference;
  readonly result: Reference;
  readonly stopped: DriverStoppedReceipt;
  readonly admission: DriverAdmissionReceipt;
}

/** Trusted private adapters only. C's installed authority/discovery insertion remains unavailable until supplied. */
export interface SelfEditDriverPorts {
  readonly execution: Extract<SelfEditDriverExecution, { kind: "self_edit" }>;
  readonly scope: { readonly tenant: string; readonly deploymentId: string };
  readonly discovery: Pick<SelfEditDriverDiscoveryPorts, "scan" | "subscribe">;
  /** Actual retained controller role, directory/execution registration and generation checks over verified native IPC. */
  assertScope(signal: AbortSignal): Promise<void>;
  /** Short owned Runtime; validate the domain job/result against its pinned native completion before returning. */
  readCanonical(jobId: string, signal: AbortSignal, request: DriverReadRequest): Promise<DriverCanonicalRead>;
  /** Existing Source/native intents, supervisor journal and private completion facts. No effects or guessed absence. */
  recover(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverRecovery>;
  /** These effect owners commit/reconcile their intent before effects and repeat exact canonical/native fences internally. */
  source(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverEffectReceipt>;
  cancel(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverEffectReceipt>;
  swap(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverEffectReceipt>;
  /** Native read-only prior-engine proof. Replies are parsed with the managedPrior* schemas; JSON never grants authority. */
  readonly prior: {
    capturePrior(scope: ManagedPriorScope, signal: AbortSignal): Promise<ManagedPriorCaptureResult>;
    assertPriorUnchanged(request: ManagedPriorAssertionRequest, signal: AbortSignal): Promise<ManagedPriorAssertionResult>;
  };
  catchUp(read: DriverCanonicalRead, input: Extract<DriverRecovery, { kind: "catch_up" }>, signal: AbortSignal): Promise<DriverCanonicalRead>;
  /** All recorded workflow consumers, including this canonical reader, must have actual native zero-tree proofs. */
  assertStopped(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverStoppedReceipt>;
  /** Actual saved desktop ACK + probation/native generation + committed revision, no new DB reader behind the stop barrier. */
  release(read: DriverCanonicalRead, input: Extract<DriverRecovery, { kind: "release" }>, stopped: DriverStoppedReceipt, signal: AbortSignal): Promise<DriverAdmissionReceipt>;
  /** Existing private atomic fact owner, idempotent on this exact revision/result/stop/admission chain. No lifecycle mutation. */
  publish(publication: DriverTerminalPublication, signal: AbortSignal): Promise<Reference>;
  /** Close owned resources/consumers through actual native cleanup even when discovery or a worker failed. */
  close(): Promise<void>;
}
export const SelfEditDriverState = { Starting: "starting", Running: "running", Closing: "closing", Closed: "closed", Failed: "failed" } as const;
type State = { kind: typeof SelfEditDriverState.Starting | typeof SelfEditDriverState.Running | typeof SelfEditDriverState.Closing | typeof SelfEditDriverState.Closed }
  | { kind: typeof SelfEditDriverState.Failed; error: Error };
export interface SelfEditDriver { readonly state: (typeof SelfEditDriverState)[keyof typeof SelfEditDriverState]; readonly done: Promise<void>; idle(): Promise<void>; close(): Promise<void> }
const sourcePhases: readonly SelfEditJob["phase"][] = [P.Requested, P.Preparing, P.Editing, P.Verifying, P.Reviewing, P.Integrating, P.Proving, P.AwaitingPromotion];
const swapPhases: readonly SelfEditJob["phase"][] = [P.Handoff, P.Draining, P.Activating, P.Checking, P.RollingBack];
export function driverJobFence(job: SelfEditJob): DriverJobFence {
  return { tenant: job.tenant, jobId: job.jobId, sessionId: job.sessionId, attempt: job.attempt, revision: job.revision,
    leaseGeneration: job.leaseGeneration, deploymentId: job.target.deploymentId };
}
/**
 * Prior-engine guard around one swap effect. Transitions:
 * Idle --capture: captured--> Captured --swap settled--> Done
 * Captured --swap cancelled--> Swapped --assert: unchanged (same scope + snapshot)--> Done
 * Anything else (unavailable, changed, other scope/snapshot/attempt, malformed or thrown) refuses: admission stays closed, the fence is retained.
 */
export const DriverPriorStep = { Idle: "idle", Captured: "captured", Swapped: "swapped", Done: "done" } as const;
export async function runSwapWithPrior(ports: Pick<SelfEditDriverPorts, "prior" | "swap">, read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverEffectReceipt> {
  const scope: ManagedPriorScope = { jobId: read.job.jobId, attempt: read.job.attempt, deploymentId: read.job.target.deploymentId };
  let step: (typeof DriverPriorStep)[keyof typeof DriverPriorStep] = DriverPriorStep.Idle;
  const captured = managedPriorCaptureSchema.parse(await ports.prior.capturePrior({ ...scope }, signal));
  if (captured.kind !== ManagedPriorKind.Captured) refuse();
  step = DriverPriorStep.Captured; signal.throwIfAborted();
  const receipt = await ports.swap(read, signal);
  if (receipt.outcome !== "cancelled") return receipt;
  step = DriverPriorStep.Swapped;
  const proof = managedPriorAssertionSchema.parse(await ports.prior.assertPriorUnchanged({ ...scope, snapshotId: captured.snapshotId }, signal));
  if (proof.kind !== ManagedPriorKind.Unchanged || proof.snapshotId !== captured.snapshotId || proof.jobId !== scope.jobId || proof.attempt !== scope.attempt ||
    proof.deploymentId !== scope.deploymentId) refuse();
  step = DriverPriorStep.Done; void step;
  return receipt;
}
function refuse(): never { throw new Error("self_edit_driver_evidence_unconfirmed"); }
const sameReference = (a: Reference, b: Reference) => isDeepStrictEqual(sourceWorkerFileReferenceSchema.parse(a), sourceWorkerFileReferenceSchema.parse(b));

/**
 * Starting -> Running after scope + scan/replay; one job effect at a time for the deployment.
 * Hints only invalidate. recover -> fresh canonical reread -> one fenced effect -> repeat.
 * Cancellation aborts the current port but never frees its queue slot before actual settlement.
 * Unknown effects fail closed; close waits for workers and independently attempts both cleanup owners.
 */
export async function startSelfEditDriver(ports: SelfEditDriverPorts, signal?: AbortSignal): Promise<SelfEditDriver> {
  const stop = new AbortController(), pending = new Map<string, SelfEditDiscoveryHint>(), scope = structuredClone(ports.scope);
  const execution = selfEditDriverExecutionSchema.parse(ports.execution);
  if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit) throw new Error("self_edit_driver_execution_disabled");
  let state: State = { kind: SelfEditDriverState.Starting }, discovery: SelfEditDriverDiscovery | undefined;
  let work: Promise<void> | undefined, closeWork: Promise<void> | undefined;
  let resolveDone!: () => void, rejectDone!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  void done.catch(() => undefined);
  let active: { fence: DriverJobFence; stop: AbortController } | undefined;
  const running = () => state.kind === SelfEditDriverState.Starting || state.kind === SelfEditDriverState.Running;
  const fail = () => { const error = new Error("self_edit_driver_unconfirmed"); state = { kind: SelfEditDriverState.Failed, error }; rejectDone(error); pending.clear(); stop.abort(); active?.stop.abort(); };
  const checkRead = (value: DriverCanonicalRead, jobId: string): DriverCanonicalRead => {
    const read = structuredClone(value), job = read.job, completion = driverRuntimeCompletionSchema.parse(read.completion), fence = driverJobFence(job);
    selfEditCallerOf(job); sourceWorkerFileReferenceSchema.parse(read.reference);
    const expected = { jobId: fence.jobId, sessionId: fence.sessionId, tenant: fence.tenant, attempt: fence.attempt, revision: fence.revision,
      leaseGeneration: fence.leaseGeneration, target: { deploymentId: fence.deploymentId }, phase: job.phase };
    if (jobId !== job.jobId || job.tenant !== scope.tenant || job.target.deploymentId !== scope.deploymentId ||
      !isDeepStrictEqual(completion.snapshot, expected) || !sameReference(completion.references.manifest, execution.runtimeWorker)) refuse();
    return read;
  };
  const readJob = async (jobId: string, request: DriverReadRequest) => {
    if (stop.signal.aborted) return null;
    await ports.assertScope(stop.signal); if (stop.signal.aborted) return null;
    const read = await ports.readCanonical(jobId, stop.signal, request);
    return checkRead(read, jobId);
  };
  const checkEffect = (receipt: DriverEffectReceipt, read: DriverCanonicalRead) => {
    sourceWorkerFileReferenceSchema.parse(receipt.evidence);
    if (!isDeepStrictEqual(receipt.fence, driverJobFence(read.job)) || !["settled", "cancelled"].includes(receipt.outcome)) refuse();
  };
  const stopped = async (read: DriverCanonicalRead, effectSignal: AbortSignal) => {
    const proof = structuredClone(await ports.assertStopped(read, effectSignal)); sourceWorkerFileReferenceSchema.parse(proof.evidence);
    if (!isDeepStrictEqual(proof.fence, driverJobFence(read.job)) || !sameReference(proof.runtime, read.reference)) refuse();
    return proof;
  };
  const offerFor = (read: DriverCanonicalRead, input: ManagedDesktopOffer) => {
    const offer = managedDesktopOffer(input), job = read.job;
    if (offer.clientTier !== "desktop" || offer.context.kind !== "job" || offer.context.jobId !== job.jobId || offer.context.attempt !== job.attempt || offer.context.sessionId !== job.sessionId) refuse();
    return offer;
  };
  const admissionFor = (read: DriverCanonicalRead, input: DriverAdmissionReceipt) => {
    const admission = structuredClone(input); sourceWorkerFileReferenceSchema.parse(admission.evidence);
    if (!isDeepStrictEqual(admission.fence, driverJobFence(read.job))) refuse();
    if (admission.kind === "released") sourceWorkerFileReferenceSchema.parse(admission.commit);
    else if (admission.kind !== "unchanged" || read.job.phase !== P.Cancelled) refuse();
    return admission;
  };
  const effect = async (read: DriverCanonicalRead, plan: DriverRecovery, effectSignal: AbortSignal) => {
    effectSignal.throwIfAborted();
    const job = read.job;
    switch (plan.kind) {
      case "unknown": refuse();
      case "none": return false;
      case "source":
        if (!sourcePhases.includes(job.phase) || !(Date.now() < Date.parse(job.deadline))) refuse();
        checkEffect(await ports.source(read, effectSignal), read); return true;
      case "cancel":
        if (job.phase !== P.Cancelling) refuse();
        checkEffect(await ports.cancel(read, effectSignal), read); return true;
      case "swap":
        if (!swapPhases.includes(job.phase)) refuse();
        checkEffect(await runSwapWithPrior(ports, read, effectSignal), read); return true;
      case "catch_up": {
        if (!swapPhases.includes(job.phase)) refuse(); offerFor(read, plan.offer); sourceWorkerFileReferenceSchema.parse(plan.journal);
        const committed = checkRead(await ports.catchUp(read, plan, effectSignal), job.jobId);
        if (committed.completion.kind !== "runtime_committed" || committed.job.attempt !== job.attempt || committed.job.revision < job.revision ||
          committed.job.phase !== P.Completed && committed.job.phase !== P.RolledBack) refuse();
        return true;
      }
      case "release": {
        if (job.phase !== P.Completed && job.phase !== P.RolledBack) refuse(); offerFor(read, plan.offer);
        const committed = checkRead(plan.committed, job.jobId);
        if (committed.completion.kind !== "runtime_committed" || !isDeepStrictEqual(committed.job, job)) refuse();
        const proof = await stopped(read, effectSignal); effectSignal.throwIfAborted();
        const released = admissionFor(read, await ports.release(read, plan, proof, effectSignal));
        if (released.kind !== "released" || !sameReference(released.commit, committed.reference)) refuse();
        return true;
      }
      case "publish": {
        if (job.phase !== P.Completed && job.phase !== P.RolledBack && job.phase !== P.Cancelled) refuse();
        const admission = admissionFor(read, plan.admission), proof = await stopped(read, effectSignal);
        effectSignal.throwIfAborted();
        sourceWorkerFileReferenceSchema.parse(await ports.publish({ fence: driverJobFence(job), phase: job.phase, resultReceiptId: job.resultReceiptId,
          terminalUsage: read.terminalUsage, runtime: read.reference, result: read.completion.references.result, stopped: proof, admission }, effectSignal));
        return true;
      }
    }
    const exhaustive: never = plan; void exhaustive; refuse();
  };
  const processJob = async (hint: SelfEditDiscoveryHint) => {
    let previous: { fence: DriverJobFence; kind: DriverRecovery["kind"] } | undefined;
    for (let steps = 0; steps < 32 && running() && !stop.signal.aborted; steps++) {
      const observed = await readJob(hint.jobId, { sessionId: hint.sessionId, attempt: hint.attempt });
      if (!observed || !running() || stop.signal.aborted) return;
      if (observed.job.sessionId !== hint.sessionId || observed.job.attempt < hint.attempt || observed.job.revision < hint.revision) refuse();
      const plan = structuredClone(await ports.recover(observed, stop.signal));
      if (!running() || stop.signal.aborted) return;
      // Reconciliation can await native queries. Never execute its stale plan against the earlier canonical snapshot.
      const current = await readJob(hint.jobId, { sessionId: observed.job.sessionId, attempt: observed.job.attempt });
      if (!current || !running() || stop.signal.aborted) return;
      if (!isDeepStrictEqual(current.job, observed.job)) continue;
      if (plan.kind !== "none" && previous?.kind === plan.kind && isDeepStrictEqual(previous.fence, driverJobFence(current.job))) refuse();
      const controller = new AbortController(); active = { fence: driverJobFence(current.job), stop: controller };
      const effectSignal = AbortSignal.any([stop.signal, controller.signal]);
      try { if (!await effect(current, plan, effectSignal)) return; }
      finally { active = undefined; }
      previous = { fence: driverJobFence(current.job), kind: plan.kind };
      if (effectSignal.aborted) return;
    }
    if (running() && !stop.signal.aborted) refuse();
  };
  const kick = () => {
    if (work || !running() || stop.signal.aborted) return;
    work = Promise.resolve().then(async () => {
      while (pending.size && running() && !stop.signal.aborted) {
        const [jobId, hint] = pending.entries().next().value!; pending.delete(jobId); await processJob(hint);
      }
    }).catch(() => { fail(); }).finally(() => { work = undefined; if (pending.size && running()) kick(); });
  };
  const changed = (input: SelfEditDiscoveryHint) => {
    if (!running() || stop.signal.aborted) return;
    try {
      const hint = selfEditDiscoveryHintSchema.parse(input), prior = pending.get(hint.jobId);
      if (prior && prior.revision > hint.revision) return;
      if (!prior && pending.size >= 128) refuse();
      pending.set(hint.jobId, hint);
      if (active?.fence.jobId === hint.jobId && (hint.attempt > active.fence.attempt || hint.phase === P.Cancelling || hint.phase === P.Cancelled)) active.stop.abort();
      kick();
    } catch { fail(); }
  };
  const close = (): Promise<void> => {
    if (closeWork) return closeWork;
    state = { kind: SelfEditDriverState.Closing }; pending.clear(); stop.abort(); active?.stop.abort(); signal?.removeEventListener("abort", abort);
    closeWork = (async () => {
      let failed = false;
      try {
        const results = await withTimeout(30, () => Promise.allSettled([discovery?.close(), work]), () => new Error("self_edit_driver_close_unconfirmed"));
        failed = results.some(result => result.status === "rejected");
      } catch { failed = true; }
      try { await withTimeout(30, () => ports.close(), () => new Error("self_edit_driver_close_unconfirmed")); } catch { failed = true; }
      if (failed) { fail(); throw new Error("self_edit_driver_close_unconfirmed"); }
      state = { kind: SelfEditDriverState.Closed };
      resolveDone();
    })();
    void closeWork.catch(() => undefined); return closeWork;
  };
  const abort = () => { void close(); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) throw new Error();
    await ports.assertScope(stop.signal);
    stop.signal.throwIfAborted();
    discovery = await discoverSelfEditJobs({ ...ports.discovery, changed, failed: fail, signal: stop.signal });
    if (!running() || stop.signal.aborted) throw new Error();
    state = { kind: SelfEditDriverState.Running };
  } catch { fail(); await close(); throw new Error("self_edit_driver_unavailable"); }
  return { get state() { return state.kind; }, done, async idle() { while (work) await work; if (state.kind === SelfEditDriverState.Failed) throw state.error; }, close };
}
