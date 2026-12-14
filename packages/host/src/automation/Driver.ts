import { createHash } from "node:crypto";
import { newId, withTimeout, type ExecutorHandle, type ExecutorResult, type ManagedExecutor } from "@agent-harness/core";
import { automationIdentityMatches, type AutomationRun } from "@agent-harness/sessions";
import { AutomationArtifactService, applyAutomationRunEvent, automationRunAuthorized, automationCandidateValid, readAutomationBytes, type AutomationTransactions } from "@agent-harness/sessions/services";

type Owned = { handle: ExecutorHandle; timer: ReturnType<typeof setTimeout>; heartbeat: ReturnType<typeof setInterval>; result?: ExecutorResult; operation?: Promise<void> };
export interface AutomationDriverOptions {
  transaction: AutomationTransactions; executor: ManagedExecutor; workerId: string; tenant: string;
  /** Null until the trusted activated bundle has been hashed and attested. Never sourced from API params. */
  activatedBundleSha256: string | null;
  report(error: unknown): void;
}
/** Host effect owner. Durable transitions stay in sessions; receipts are fenced candidate evidence only. */
export class AutomationRunDriver {
  private readonly owned = new Map<string, Owned>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly artifacts: AutomationArtifactService;
  private recoveryCursor: string | undefined;
  constructor(private readonly options: AutomationDriverOptions) { this.artifacts = new AutomationArtifactService(options.transaction); }
  private async event(runId: string, event: Parameters<typeof applyAutomationRunEvent>[2]) { return this.options.transaction(env => applyAutomationRunEvent(env, runId, event)); }
  async sync(runId: string): Promise<void> {
    let run = await this.options.transaction(env => env.uow.automationRuns.get(runId));
    if (!run || run.tenant !== this.options.tenant || run.state.phase === "terminal") return;
    if (run.state.phase === "queued") {
      if (!this.starting.has(runId)) {
        const work = this.launch(run).catch(this.options.report).finally(() => { this.starting.delete(runId); });
        this.starting.set(runId, work);
      }
      return;
    }
    if (!await this.options.transaction(env => automationRunAuthorized(env, run!))) run = await this.event(runId, { kind: "stop", reason: "grant_revoked" });
    if (Date.now() >= run.snapshot.deadlineAt) run = await this.event(runId, { kind: "stop", reason: "timed_out" });
    if ("attempt" in run.state && Date.now() >= run.state.attempt.leaseUntil) run = await this.event(runId, { kind: "lease_expired" });
    const owned = this.owned.get(runId);
    if (!owned || owned.operation) return;
    if ("attempt" in run.state && run.state.attempt.workerId === this.options.workerId && automationIdentityMatches(run.state.attempt, owned.handle.identity)) {
      if (run.state.phase === "stopping") {
        owned.operation = this.stop(run, owned).catch(this.options.report).finally(() => { delete owned.operation; });
      } else if (run.state.phase === "finalizing") {
        owned.operation = this.finalize(run, owned).catch(this.options.report).finally(() => { delete owned.operation; });
      } else await this.event(runId, { kind: "heartbeat", identity: owned.handle.identity, workerId: this.options.workerId, leaseMs: 30_000 });
    }
  }
  /** Called by the existing host recovery owner; never relaunches an active/lost attempt. */
  async reconcile(): Promise<void> {
    const runs = await this.options.transaction(env => env.uow.automationRuns.active(this.options.tenant, 200, this.recoveryCursor));
    this.recoveryCursor = runs.length === 200 ? runs[runs.length - 1]!.id : undefined;
    for (const run of runs) await this.sync(run.id);
    const pending = await this.options.transaction(env => env.uow.automationArtifacts.pending(20));
    for (const write of pending) await this.artifacts.reconcile(write.id).catch(this.options.report);
  }
  private async launch(initial: AutomationRun): Promise<void> {
    const run = await this.options.transaction(async env => {
      const current = await env.uow.automationRuns.get(initial.id);
      if (!current || current.state.phase !== "queued") return null;
      if (this.options.activatedBundleSha256 === null || current.snapshot.runtimeBundleSha256 !== this.options.activatedBundleSha256) return applyAutomationRunEvent(env, current.id, { kind: "denied", reason: "runtime_unavailable" });
      if (!await automationRunAuthorized(env, current)) return applyAutomationRunEvent(env, current.id, { kind: "stop", reason: "grant_revoked" });
      return applyAutomationRunEvent(env, current.id, { kind: "claim", workerId: this.options.workerId, attemptId: newId(), leaseMs: 30_000 });
    });
    if (!run || run.state.phase !== "starting" || run.state.attempt.workerId !== this.options.workerId || run.snapshot.runtimeBundleSha256 === null) return;
    const identity = run.state.attempt;
    const timer = setTimeout(() => { void this.event(run.id, { kind: "stop", reason: "timed_out" }).then(() => this.sync(run.id)).catch(this.options.report); }, Math.max(1, run.snapshot.deadlineAt - Date.now()));
    timer.unref?.();
    try {
      const receipt = await this.options.executor.start(structuredClone({ ...run.snapshot, ...identity, runtimeBundleSha256: run.snapshot.runtimeBundleSha256, deadlineAt: run.snapshot.deadlineAt }), {
        readUpload: async (fileId, options) => {
          const resource = await this.options.transaction(async env => {
          const current = await env.uow.automationRuns.get(run.id);
          if (!current || !("attempt" in current.state) || !automationIdentityMatches(current.state.attempt, identity) || !["starting", "running"].includes(current.state.phase) || !current.snapshot.policy.uploadFileIds.includes(fileId) || !await automationRunAuthorized(env, current)) return null;
          const file = await env.uow.sessionFiles.get(fileId);
          if (!file || file.deletedAt !== null || file.sessionId !== run.sessionId || file.tenant !== run.tenant || file.bytes > options.maxBytes || !env.files || options.signal?.aborted) return null;
            return { file, store: env.files };
          });
          if (!resource) return null;
          const stream = await resource.store.get(resource.file.tenant, resource.file.storeKey);
          if (!stream) return null;
          const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(options.signal ? [options.signal] : [])]);
          const data = await readAutomationBytes(stream, Math.min(resource.file.bytes, options.maxBytes), signal);
          if (data.byteLength !== resource.file.bytes || createHash("sha256").update(data).digest("hex") !== resource.file.sha256 || !await this.options.transaction(env => automationRunAuthorized(env, run))) return null;
          return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(data); controller.close(); } });
        },
      });
      if (receipt.kind === "refused") { clearTimeout(timer); await this.event(run.id, { kind: "refused", identity, workerId: this.options.workerId, reason: receipt.reason }); return; }
      const heartbeat = setInterval(() => { void this.sync(run.id).catch(this.options.report); }, 10_000);
      heartbeat.unref?.();
      const owned: Owned = { handle: receipt.handle, timer, heartbeat };
      this.owned.set(run.id, owned);
      if (!automationIdentityMatches(receipt.handle.identity, identity)) {
        await this.event(run.id, { kind: "stop", reason: "executor_lost" });
        await receipt.handle.cancel("cancelled").catch(this.options.report);
        return;
      }
      await this.event(run.id, { kind: "started", identity, workerId: this.options.workerId });
      void receipt.handle.result.then(async result => {
        if (!automationIdentityMatches(result.identity, identity)) { await this.event(run.id, { kind: "stop", reason: "executor_lost" }); await this.sync(run.id); return; }
        const valid = this.resultValid(run, result);
        if (valid) owned.result = { identity: { runId: result.identity.runId, sessionId: result.identity.sessionId, attemptId: result.identity.attemptId, leaseEpoch: result.identity.leaseEpoch }, outcome: result.outcome, cleanup: result.cleanup, assertions: result.assertions.map(a => ({ title: a.title, outcome: a.outcome, durationMs: a.durationMs })), logs: result.logs, resultJson: result.resultJson, artifacts: result.artifacts.map(a => ({ artifactId: a.artifactId, kind: a.kind, name: a.name, mediaType: a.mediaType, bytes: a.bytes, sha256: a.sha256 })) };
        await this.event(run.id, { kind: "ended", identity, workerId: this.options.workerId, outcome: valid ? result.outcome : "failed", cleanup: result.cleanup });
        await this.sync(run.id);
      }).catch(async error => { this.options.report(error); await this.event(run.id, { kind: "stop", reason: "executor_lost" }); await this.sync(run.id); }).catch(this.options.report);
      await this.sync(run.id);
    } catch (error) {
      // A thrown start is not a refusal receipt: launch may already have happened. Never infer exit.
      this.options.report(error);
      await this.event(run.id, { kind: "stop", reason: "executor_lost" });
    }
  }
  private resultValid(run: AutomationRun, result: ExecutorResult): boolean {
    const limits = run.snapshot.policy.limits;
    if (!result || !["succeeded", "failed", "cancelled", "timed_out", "lost"].includes(result.outcome) || !["exited", "unconfirmed"].includes(result.cleanup) || !Array.isArray(result.assertions) || result.assertions.length > limits.assertionCount || result.assertions.some(a => !a || typeof a.title !== "string" || a.title.length > 2000 || !["passed", "failed"].includes(a.outcome) || !Number.isFinite(a.durationMs) || a.durationMs < 0) || typeof result.logs !== "string" || Buffer.byteLength(result.logs) > limits.logBytes || result.resultJson !== null && (typeof result.resultJson !== "string" || Buffer.byteLength(result.resultJson) > limits.resultBytes) || !Array.isArray(result.artifacts) || result.artifacts.length > limits.artifactCount || result.artifacts.some(a => !automationCandidateValid(run, a)) || new Set(result.artifacts.map(a => a.artifactId)).size !== result.artifacts.length || result.artifacts.reduce((sum, a) => sum + a.bytes, 0) > limits.artifactTotalBytes) return false;
    if (result.outcome === "succeeded" && result.assertions.some(a => a.outcome === "failed")) return false;
    if (result.artifacts.some(candidate => candidate.artifactId.startsWith("host_"))) return false;
    try { if (result.resultJson !== null) JSON.parse(result.resultJson); } catch { return false; }
    return true;
  }
  private async stop(run: AutomationRun, owned: Owned): Promise<void> {
    if (run.state.phase !== "stopping") return;
    const receipt = await withTimeout(5, () => owned.handle.cancel(run.state.phase === "stopping" && run.state.reason === "timed_out" ? "timed_out" : "cancelled"));
    if (receipt.kind !== "exited" || !automationIdentityMatches(receipt.identity, owned.handle.identity)) return;
    await this.event(run.id, { kind: "exit_confirmed", identity: receipt.identity, workerId: this.options.workerId });
    const current = await this.options.transaction(env => env.uow.automationRuns.get(run.id));
    if (current?.state.phase === "finalizing") await this.finalize(current, owned);
  }
  private async finalize(run: AutomationRun, owned: Owned): Promise<void> {
    if (run.state.phase !== "finalizing") return;
    clearTimeout(owned.timer);
    let error: "artifact_invalid" | "artifact_storage_failed" | undefined;
    if (owned.result && this.resultValid(run, owned.result) && run.state.outcome !== "cancelled" && run.state.outcome !== "lost") {
      try {
        await this.event(run.id, { kind: "evidence", identity: owned.handle.identity, workerId: this.options.workerId, assertions: owned.result.assertions });
        for (const candidate of owned.result.artifacts) await this.artifacts.capture(run.id, owned.handle.identity, owned.handle, candidate, AbortSignal.timeout(30_000));
        const fields: { artifactId: string; kind: "log" | "result"; name: string; mediaType: string; text: string }[] = [];
        if (run.snapshot.policy.capture.logs && owned.result.logs) fields.push({ artifactId: "host_logs", kind: "log", name: "execution.log", mediaType: "text/plain", text: owned.result.logs });
        if (owned.result.resultJson !== null) fields.push({ artifactId: "host_result", kind: "result", name: "result.json", mediaType: "application/json", text: owned.result.resultJson });
        for (const field of fields) {
          const bytes = new TextEncoder().encode(field.text);
          const candidate = { artifactId: field.artifactId, kind: field.kind, name: field.name, mediaType: field.mediaType, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
          const handle: ExecutorHandle = { ...owned.handle, readArtifact: async () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
          await this.artifacts.capture(run.id, owned.handle.identity, handle, candidate, AbortSignal.timeout(30_000));
        }
      } catch (failure) { this.options.report(failure); error = "artifact_storage_failed"; }
    } else if (owned.result && !this.resultValid(run, owned.result)) error = "artifact_invalid";
    const released = await withTimeout(5, () => owned.handle.releaseArtifacts());
    if (released.kind !== "released" || !automationIdentityMatches(released.identity, owned.handle.identity)) return;
    await this.event(run.id, { kind: "finalized", identity: released.identity, workerId: this.options.workerId, ...(error ? { error } : {}) });
    clearInterval(owned.heartbeat);
    this.owned.delete(run.id);
  }
  async stopOwned(): Promise<void> {
    for (const runId of this.starting.keys()) await this.event(runId, { kind: "stop", reason: "executor_lost" }).catch(this.options.report);
    for (const [runId, owned] of this.owned) {
      clearTimeout(owned.timer);
      clearInterval(owned.heartbeat);
      await this.event(runId, { kind: "stop", reason: "executor_lost" }).catch(this.options.report);
      const run = await this.options.transaction(env => env.uow.automationRuns.get(runId)).catch(error => { this.options.report(error); return null; });
      if (run) await this.stop(run, owned).catch(this.options.report);
      else {
        // Storage loss never prevents an OS stop request, and cannot manufacture durable terminal state.
        const receipt = await withTimeout(5, () => owned.handle.cancel("cancelled")).catch(error => { this.options.report(error); return null; });
        if (receipt?.kind === "exited" && automationIdentityMatches(receipt.identity, owned.handle.identity)) await withTimeout(5, () => owned.handle.releaseArtifacts()).catch(this.options.report);
      }
    }
  }
}
