import { createHash } from "node:crypto";
import { AiCallerKind, AiErrorCode, AutomationArtifactKind, withTimeout, type AiCaller, type ExecutorArtifactCandidate, type ExecutorHandle, type ExecutorIdentity } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused, SessionForbidden } from "../Errors";
import { automationIdentityMatches, type AutomationRun } from "../automation/State";
import type { AutomationArtifact, AutomationArtifactWrite } from "../automation/Records";
import { attachFile, requireFileStore } from "./SessionFiles";
import { fenceBlobReference, putOwnedBlob } from "./BlobOwnership";
import { releaseFileBlobs } from "./SessionFileBlobs";
import { automationRunAuthorized, getAutomationRun } from "./AutomationRuns";
import { sessionAccess, withSessionCleanupActivity, type SessionEnv } from "./Support";

export type AutomationTransactions = <T>(work: (env: SessionEnv) => Promise<T>) => Promise<T>;
export type AutomationArtifactInput = { caller: AiCaller; artifactId: string };
export function automationArtifactView(artifact: AutomationArtifact) {
  const { tenant: _tenant, blobKey: _key, artifactId: _candidateId, ...view } = artifact;
  return view;
}
const digest = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");
const invalid = (message: string): never => { throw new SessionRefused(AiErrorCode.InvalidInput, message); };
const fenced = (run: AutomationRun, identity: ExecutorIdentity): boolean => run.state.phase === "finalizing" && automationIdentityMatches(run.state.attempt, identity);

export async function readAutomationBytes(stream: ReadableStream<Uint8Array>, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const abort = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const read = await reader.read();
      signal.throwIfAborted();
      if (read.done) break;
      if (!(read.value instanceof Uint8Array) || (bytes += read.value.byteLength) > maxBytes) invalid("automation bytes exceed their ceiling");
      chunks.push(read.value.slice());
    }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    return data;
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export function automationCandidateValid(run: AutomationRun, candidate: ExecutorArtifactCandidate): boolean {
  const policy = run.snapshot.policy;
  if (!candidate || typeof candidate.artifactId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(candidate.artifactId) || typeof candidate.name !== "string" || !candidate.name.isWellFormed() || candidate.name.length < 1 || candidate.name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(candidate.name) || candidate.name === "." || candidate.name === ".." || typeof candidate.mediaType !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(candidate.mediaType) || candidate.mediaType.length > 127 || !/^[a-f0-9]{64}$/.test(candidate.sha256) || !Number.isSafeInteger(candidate.bytes) || candidate.bytes < 0 || candidate.bytes > policy.limits.artifactBytes) return false;
  switch (candidate.kind) {
    case AutomationArtifactKind.Screenshot: return policy.capture.screenshots && ["image/png", "image/jpeg", "image/webp"].includes(candidate.mediaType);
    case AutomationArtifactKind.Download: return policy.capture.downloads;
    case AutomationArtifactKind.Trace: return policy.capture.kind === "sensitive_trace" && candidate.mediaType === "application/zip";
    case AutomationArtifactKind.Log: return policy.capture.logs && candidate.bytes <= policy.limits.logBytes;
    case AutomationArtifactKind.Result: return candidate.bytes <= policy.limits.resultBytes;
    default: { const exhaustive: never = candidate.kind; return exhaustive; }
  }
}

export class AutomationArtifactService {
  constructor(private readonly transaction: AutomationTransactions) {}
  async capture(runId: string, identity: ExecutorIdentity, handle: ExecutorHandle, candidate: ExecutorArtifactCandidate, signal: AbortSignal): Promise<AutomationArtifact> {
    const run = await this.transaction(async env => {
      const run = await env.uow.automationRuns.get(runId);
      if (!run || !fenced(run, identity) || !automationIdentityMatches(handle.identity, identity) || !(await automationRunAuthorized(env, run))) throw new SessionConflict(AiErrorCode.VersionConflict, "artifact capture has no live owned authority");
      if (!automationCandidateValid(run, candidate)) invalid("invalid artifact candidate");
      return run;
    });
    const stream = await withTimeout(30, timeout => handle.readArtifact(candidate.artifactId, { maxBytes: candidate.bytes, signal: AbortSignal.any([signal, timeout]) }));
    if (!stream) invalid("artifact candidate bytes are unavailable");
    const data = await readAutomationBytes(stream!, candidate.bytes, signal);
    if (data.byteLength !== candidate.bytes || digest(data) !== candidate.sha256) invalid("artifact bytes differ from their candidate hash or length");
    const id = `a_${digest(`${run.id}\0${identity.attemptId}\0${identity.leaseEpoch}\0${candidate.artifactId}`)}`;
    await this.transaction(async env => {
      const current = await env.uow.automationRuns.get(runId);
      if (!current || !fenced(current, identity) || !(await automationRunAuthorized(env, current))) throw new SessionConflict(AiErrorCode.VersionConflict, "artifact authority changed during read");
      const artifacts = await env.uow.automationArtifacts.list(runId);
      const staged = await env.uow.automationArtifacts.stagedUsage(runId, id);
      if (!artifacts.some(artifact => artifact.id === id) && (artifacts.length + staged.count >= run.snapshot.policy.limits.artifactCount || artifacts.reduce((sum, item) => sum + item.bytes, candidate.bytes + staged.bytes) > run.snapshot.policy.limits.artifactTotalBytes)) invalid("artifact manifest and staging exceed run ceilings");
      if (await env.uow.automationArtifacts.write(id)) return;
      await env.uow.automationArtifacts.reserve({ id, tenant: run.tenant, sessionId: run.sessionId, runId, artifactId: candidate.artifactId, sha256: candidate.sha256, candidate: { ...candidate }, attemptId: identity.attemptId, leaseEpoch: identity.leaseEpoch, stagedBytes: Buffer.from(data).toString("base64"), state: { kind: "reserved" }, revision: 1, createdAt: env.clock.now().getTime() });
    });
    return this.persist(id);
  }
  async persist(id: string): Promise<AutomationArtifact> {
    return withSessionCleanupActivity(this.transaction, () => this.persistOwned(id));
  }
  private async persistOwned(id: string): Promise<AutomationArtifact> {
    const staged = await this.transaction(async env => ({ write: await env.uow.automationArtifacts.write(id), beginCleanupActivity: env.beginCleanupActivity, store: requireFileStore(env), existing: await env.uow.automationArtifacts.get(id) }));
    if (staged.existing) return staged.existing;
    const write = staged.write;
    if (!write || write.stagedBytes === null || write.state.kind === "cleaned" || write.state.kind === "cleanup_required") return invalid("artifact staging is unavailable");
    const data = Buffer.from(write.stagedBytes, "base64");
    if (data.byteLength !== write.candidate.bytes || digest(data) !== write.sha256) invalid("artifact staging hash mismatch");
    const blob = await putOwnedBlob(work => this.transaction(env => work(env.uow)), staged.store, { tenant: write.tenant, data, sha256: write.sha256, maxBytes: Math.max(1, write.candidate.bytes) }, "artifact:" + id, staged.beginCleanupActivity);
    if (blob.sha256 !== write.sha256 || blob.bytes !== write.candidate.bytes) invalid("file store returned inconsistent artifact metadata");
    await this.transaction(async env => {
      const current = await env.uow.automationArtifacts.write(id);
      if (!current || current.state.kind === "attached") return;
      if (current.state.kind === "cleanup_required" || current.state.kind === "cleaned") return invalid("artifact staging is already being cleaned");
      await fenceBlobReference(env.uow, { tenant: write.tenant, sha256: write.sha256, storeKey: blob.key });
      if (!(await env.uow.automationArtifacts.replaceWrite({ ...current, state: { kind: "stored", blobKey: blob.key, existed: blob.existed }, revision: current.revision + 1 }, current.revision))) throw new SessionConflict(AiErrorCode.VersionConflict, "artifact staging revision changed");
    });
    return this.transaction(async env => {
      const existing = await env.uow.automationArtifacts.get(id);
      if (existing) return existing;
      const current = await env.uow.automationArtifacts.write(id);
      const run = await env.uow.automationRuns.get(write.runId);
      if (!current || current.state.kind !== "stored" || !run || !fenced(run, { runId: run.id, sessionId: run.sessionId, attemptId: write.attemptId, leaseEpoch: write.leaseEpoch }) || !(await automationRunAuthorized(env, run))) throw new SessionConflict(AiErrorCode.VersionConflict, "artifact finalization lost authority; staged cleanup remains durable");
      const artifact: AutomationArtifact = { ...write.candidate, id, tenant: write.tenant, sessionId: write.sessionId, runId: write.runId, attemptId: write.attemptId, leaseEpoch: write.leaseEpoch, blobKey: blob.key, sensitive: write.candidate.kind === AutomationArtifactKind.Trace, createdAt: env.clock.now().getTime() };
      await fenceBlobReference(env.uow, { tenant: artifact.tenant, sha256: artifact.sha256, storeKey: artifact.blobKey });
      await env.uow.automationArtifacts.add(artifact);
      if (!(await env.uow.automationArtifacts.replaceWrite({ ...current, stagedBytes: null, state: { kind: "attached", blobKey: blob.key }, revision: current.revision + 1 }, current.revision))) throw new SessionConflict(AiErrorCode.VersionConflict, "artifact staging revision changed");
      return artifact;
    });
  }
  async reconcile(id: string): Promise<void> {
    return withSessionCleanupActivity(this.transaction, () => this.reconcileOwned(id));
  }
  private async reconcileOwned(id: string): Promise<void> {
    const current = await this.transaction(async env => {
      const write = await env.uow.automationArtifacts.write(id);
      if (!write || write.state.kind === "attached" || write.state.kind === "cleaned") return null;
      const run = await env.uow.automationRuns.get(write.runId);
      const active = run && fenced(run, { runId: run.id, sessionId: run.sessionId, attemptId: write.attemptId, leaseEpoch: write.leaseEpoch }) && await automationRunAuthorized(env, run);
      return { write, active, beginCleanupActivity: env.beginCleanupActivity, store: requireFileStore(env) };
    });
    if (!current) return;
    if (current.active) { await this.persist(id); return; }
    const write = current.write;
    let blobKey = "blobKey" in write.state ? write.state.blobKey : null;
    if (blobKey === null) {
      if (write.stagedBytes === null) invalid("reserved staging has no recoverable bytes");
      const data = Buffer.from(write.stagedBytes!, "base64");
      if (data.byteLength !== write.candidate.bytes || digest(data) !== write.sha256) invalid("staging recovery hash mismatch");
      blobKey = (await putOwnedBlob(work => this.transaction(env => work(env.uow)), current.store, { tenant: write.tenant, data, sha256: write.sha256, maxBytes: Math.max(1, data.byteLength) }, "artifact-recovery:" + id, current.beginCleanupActivity)).key;
    }
    const key = blobKey;
    await this.transaction(async env => {
      const pending = await env.uow.automationArtifacts.write(id);
      if (!pending || pending.state.kind === "attached" || pending.state.kind === "cleaned") return;
      if (!(await env.uow.automationArtifacts.replaceWrite({ ...pending, state: { kind: "cleanup_required", blobKey: key, reason: "finalization_abandoned" }, revision: pending.revision + 1 }, pending.revision))) throw new SessionConflict(AiErrorCode.VersionConflict, "cleanup staging changed");
    });
    await this.transaction(async env => {
      const pending = await env.uow.automationArtifacts.write(id);
      if (!pending || pending.state.kind !== "cleanup_required") return;
      const report = await releaseFileBlobs(env, [{ tenant: write.tenant, sha256: write.sha256, storeKey: key }]);
      if (report.failed.length > 0) return;
      if (!(await env.uow.automationArtifacts.replaceWrite({ ...pending, stagedBytes: null, state: { kind: "cleaned" }, revision: pending.revision + 1 }, pending.revision))) throw new SessionConflict(AiErrorCode.VersionConflict, "cleanup staging changed");
    });
  }
}
async function ownedArtifact(env: SessionEnv, input: AutomationArtifactInput): Promise<AutomationArtifact> {
  const artifact = await env.uow.automationArtifacts.get(input.artifactId);
  if (!artifact) throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "automation artifact not found");
  const run = await getAutomationRun(env, { caller: input.caller, runId: artifact.runId });
  if (artifact.tenant !== run.tenant || artifact.sessionId !== run.sessionId) throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "automation artifact not found");
  if (artifact.sensitive) {
    const session = await env.uow.sessions.get(artifact.sessionId);
    const grant = await env.uow.automationGrants.get(run.snapshot.grantId);
    if (input.caller.kind !== AiCallerKind.User || !session || !(await sessionAccess(env, input.caller, session, SessionAction.Admin)) || grant?.state.kind !== "approved" || grant.state.policy.capture.kind !== "sensitive_trace") throw new SessionForbidden(AiErrorCode.AutomationAuthorizationRequired, "sensitive artifacts require current person/admin capture authority");
  }
  return artifact;
}
export async function getAutomationArtifact(env: SessionEnv, input: AutomationArtifactInput) { return automationArtifactView(await ownedArtifact(env, input)); }
export async function listAutomationArtifacts(env: SessionEnv, input: { caller: AiCaller; runId: string }): Promise<{ items: ReturnType<typeof automationArtifactView>[] }> {
  const run = await getAutomationRun(env, input);
  const items = await env.uow.automationArtifacts.list(run.id);
  const visible: AutomationArtifact[] = [];
  for (const item of items) { try { visible.push(await ownedArtifact(env, { caller: input.caller, artifactId: item.id })); } catch (error) { if (!(error instanceof SessionForbidden)) throw error; } }
  return { items: visible.map(automationArtifactView) };
}
export async function readAutomationArtifact(env: SessionEnv, input: AutomationArtifactInput): Promise<{ artifact: ReturnType<typeof automationArtifactView>; data: Uint8Array }> {
  const artifact = await ownedArtifact(env, input);
  const stream = await requireFileStore(env).get(artifact.tenant, artifact.blobKey);
  if (!stream) throw new SessionNotFound(AiErrorCode.AutomationResourceNotFound, "artifact bytes not found");
  const data = await readAutomationBytes(stream, artifact.bytes, AbortSignal.timeout(30_000));
  if (data.byteLength !== artifact.bytes || digest(data) !== artifact.sha256) invalid("stored artifact hash mismatch");
  return { artifact: automationArtifactView(artifact), data };
}
export async function promoteAutomationArtifact(env: SessionEnv, input: AutomationArtifactInput) {
  const artifact = await ownedArtifact(env, input);
  await getAutomationRun(env, { caller: input.caller, runId: artifact.runId }, SessionAction.Run);
  if (artifact.sensitive) throw new SessionForbidden(AiErrorCode.AutomationAuthorizationRequired, "trace archives cannot become model attachments");
  const read = await readAutomationArtifact(env, input);
  return attachFile(env, { caller: input.caller, sessionId: artifact.sessionId, name: artifact.name, mediaType: artifact.mediaType, data: read.data });
}
