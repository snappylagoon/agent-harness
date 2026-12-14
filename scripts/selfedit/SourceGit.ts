import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditPhase, type SelfEditJob } from "@agent-harness/core";
import { normalizePath, prepareTrustedWorktreeGit } from "@agent-harness/plugin-projects";
import { runSelfEditOwnedProcess, observeSelfEditOperation, selfEditProcessIdentity, type SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import type { IntegrationPins } from "./Integrate";
import { NativePromotionFence, canonicalSelfEditPath } from "./Lock";
import { publishSwapFile, swapDigest } from "./SwapFiles";

const text = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
const operationSchema = z.strictObject({ operationId: text, jobName: text, jobId: text, attempt: z.number().int().positive(), sessionId: text,
  owner: z.strictObject({ processId: z.number().int().positive(), creationTime: z.string().regex(/^[0-9]+$/) }) });
const scopeSchema = z.strictObject({ jobId: text, attempt: z.number().int().positive(), sessionId: text, proofId: text,
  baseSha: text, mergeSha: text, treeSha: text, baseCheckout: text, repoIdentity: text,
  leaseGeneration: z.number().int().positive(), leaseReceiptId: text, executable: text, executableDigest: text, args: z.array(z.string()), operation: operationSchema });
type SourceScope = z.infer<typeof scopeSchema>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Fixed local FF effect, using the existing native process owner and the preparation owner's exact Git callback policy. */
export class SelfEditSourceGit {
  private readonly root: string;
  private readonly owner = selfEditProcessIdentity();
  private readonly started = new Set<string>();
  constructor(deploymentRoot: string) {
    this.root = join(canonicalSelfEditPath(deploymentRoot), "source-effects");
    mkdirSync(this.root, { recursive: true, mode: 0o700 }); canonicalSelfEditPath(this.root);
  }
  async prepare(job: SelfEditJob, proof: IntegrationPins & { proofId: string }, fence: NativePromotionFence): Promise<string> {
    if (job.phase !== SelfEditPhase.AwaitingPromotion || !job.authorization.localMerge || proof.proofId !== job.proof.proofId || proof.baseSha !== job.proof.integrationBaseSha || proof.mergeSha !== job.proof.mergeSha || proof.treeSha !== job.proof.treeSha ||
      normalizePath(join(this.root, "..")) !== normalizePath(fence.receipt.deploymentRoot)) throw new Error("source_git_scope_invalid");
    await fence.assert({ jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId });
    const invocation = prepareTrustedWorktreeGit(["merge", "--ff-only", "--no-edit", proof.mergeSha], job.target.baseCheckout);
    const resolved = Bun.which("git", { PATH: invocation.options.environment?.["PATH"] ?? "" });
    if (!resolved) throw new Error("source_git_executable_unavailable");
    const executable = canonicalSelfEditPath(resolved);
    const operationId = randomUUID();
    const operation: SelfEditOperationIntent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, owner: this.owner };
    const scope = scopeSchema.parse({ jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, proofId: proof.proofId,
      baseSha: proof.baseSha, mergeSha: proof.mergeSha, treeSha: proof.treeSha, baseCheckout: job.target.baseCheckout, repoIdentity: job.target.repoIdentity,
      leaseGeneration: fence.receipt.generation, leaseReceiptId: fence.receipt.receiptId, executable, executableDigest: swapDigest(executable), args: [...invocation.args], operation });
    const id = hash(scope);
    publishSwapFile(join(this.root, `${operationId}.intent.json`), JSON.stringify(operation));
    publishSwapFile(this.path(id), JSON.stringify(scope));
    await fence.pinFile(this.path(id)); await fence.pinFile(join(this.root, `${operationId}.intent.json`)); await fence.pinFile(executable);
    return id;
  }
  async execute(id: string, job: SelfEditJob, fence: NativePromotionFence, signal?: AbortSignal): Promise<string> {
    const scope = this.scope(id, job);
    if (!isDeepStrictEqual(scope.operation.owner, this.owner) || this.started.has(id) || existsSync(join(this.root, `${scope.operation.operationId}.json`)) || existsSync(this.abandoned(id))) throw new Error("source_git_reconciliation_required");
    await fence.assert({ jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId });
    const invocation = prepareTrustedWorktreeGit(["merge", "--ff-only", "--no-edit", scope.mergeSha], scope.baseCheckout);
    if (!isDeepStrictEqual(invocation.args, scope.args) || swapDigest(scope.executable) !== scope.executableDigest) throw new Error("source_git_invocation_changed");
    const remaining = Math.min(invocation.options.timeoutMs!, Date.parse(job.deadline) - Date.now());
    if (remaining <= 0 || signal?.aborted) throw new Error("source_git_cancelled_or_expired");
    this.started.add(id);
    const boundedSignal = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(remaining)]);
    const receipt = await runSelfEditOwnedProcess({ owner: this.owner, jobId: scope.jobId, attempt: scope.attempt, sessionId: scope.sessionId, operationId: scope.operation.operationId,
      executable: scope.executable, arguments: scope.args, cwd: scope.baseCheckout, environment: { ...invocation.options.environment!, GIT_TERMINAL_PROMPT: "0" }, timeoutMs: remaining,
      receiptPath: join(this.root, `${scope.operation.operationId}.json`), signal: boundedSignal, receive: () => undefined });
    if (receipt.exitCode !== 0 || receipt.timedOut || this.observe(id, job) !== "stopped") throw new Error("source_git_effect_uncertain");
    return hash({ sourceIntentId: id, operation: receipt });
  }
  /** Only this live creator can prove it never dispatched the prepared operation. A restarted owner must query native custody. */
  async abandon(id: string, fence: NativePromotionFence): Promise<void> {
    const value = scopeSchema.parse(JSON.parse(readFileSync(this.path(id), "utf8")));
    if (hash(value) !== id || !isDeepStrictEqual(value.operation.owner, this.owner) || this.started.has(id)) throw new Error("source_git_abandon_unconfirmed");
    await fence.assert({ jobId: value.jobId, attempt: value.attempt, deploymentId: fence.receipt.deploymentId });
    publishSwapFile(this.abandoned(id), JSON.stringify({ sourceIntentId: id, owner: this.owner }));
  }
  observe(id: string, job: SelfEditJob): "stopped" | "unconfirmed" {
    try {
      const value = this.scope(id, job);
      if (existsSync(this.abandoned(id))) {
        canonicalSelfEditPath(this.abandoned(id));
        if (isDeepStrictEqual(JSON.parse(readFileSync(this.abandoned(id), "utf8")), { sourceIntentId: id, owner: value.operation.owner })) return "stopped";
      }
      return observeSelfEditOperation(value.operation, this.root).state === "stopped" ? "stopped" : "unconfirmed";
    } catch { return "unconfirmed"; }
  }
  private scope(id: string, job: SelfEditJob): SourceScope {
    const path = this.path(id); canonicalSelfEditPath(path);
    const value = scopeSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    const state = "checkpoint" in job ? job.checkpoint : job;
    if (state.phase !== SelfEditPhase.Promoting || state.sourceIntentId !== id || value.proofId !== state.proof.proofId || value.baseSha !== state.proof.integrationBaseSha || value.mergeSha !== state.proof.mergeSha || value.treeSha !== state.proof.treeSha) throw new Error("source_git_proof_mismatch");
    if (hash(value) !== id || value.jobId !== job.jobId || value.attempt !== job.attempt || value.sessionId !== job.sessionId || value.baseCheckout !== job.target.baseCheckout || value.repoIdentity !== job.target.repoIdentity ||
      value.leaseGeneration !== job.leaseGeneration || value.leaseReceiptId !== job.leaseReceiptId) throw new Error("source_git_intent_mismatch");
    return value;
  }
  private path(id: string): string { if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("source_git_intent_invalid"); return join(this.root, `${id}.source.json`); }
  private abandoned(id: string): string { return join(this.root, `${id}.not-started.json`); }
}
