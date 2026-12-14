import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SelfEditEventKind as E, SelfEditPhase as P, SelfEditChildState, SelfEditCommandPurpose, type SelfEditJob, type SelfEditFact, type SelfEditEvent, type SelfEditCommandScope, type SelfEditTarget, type SelfEditTrialWorkspace, type SelfEditChildBinding } from "@agent-harness/core";
import { selfEditCommandDigest as integrationCommandDigest } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditChildRunReceipt } from "@agent-harness/sessions/selfedit/Runs";
import { SelfEditUsageState, type SelfEditUsageResult } from "@agent-harness/sessions/selfedit/Usage";
import { isDecimalUsd } from "@agent-harness/core";
export { selfEditCommandDigest as integrationCommandDigest } from "@agent-harness/sessions/selfedit/Process";
import { trustedWorktreeGit, normalizePath, listWorktrees, type GitRunner } from "@agent-harness/plugin-projects";
import { requestApproval, type ApprovalChannel } from "./Approval";
import { type SelfEditPolicy } from "./Policy";
import { parseDiffStat, type ProofBundle, type Approval } from "./Proof";
import { protectedTouched } from "./Protected";
import { candidateReviewReport } from "./Review";
import { SelfEditSourceGit } from "./SourceGit";
import { NativePromotionFence, withGoldenPromotionFence, canonicalSelfEditPath as canonical } from "./Lock";
import { SelfEditArtifactKind, selfEditArtifactSchema, selfEditArtifactDigest, selfEditArtifactFiles, type SelfEditArtifact } from "./Artifacts";

export class IntegrationRefused extends Error {
  constructor(readonly code: string) { super(code); this.name = "IntegrationRefused"; }
}
export const IntegrationPromotionStep = { Fence: "fence", GoldenLock: "golden_lock", Proof: "proof", Pin: "pin", Validate: "validate", Base: "base", Prepare: "prepare", Authorize: "authorize", Confirm: "confirm", Execute: "execute", Settle: "settle" } as const;
export type IntegrationPromotionStep = (typeof IntegrationPromotionStep)[keyof typeof IntegrationPromotionStep];
/** Fixed boundary only; native/Git/filesystem exceptions can contain private paths or credentials. */
export class IntegrationPromotionRefused extends Error {
  constructor(readonly step: IntegrationPromotionStep) { super("integration_promotion_refused"); }
}
export type IntegrationPins = {
  readonly jobId: string; readonly attempt: number; readonly baseSha: string; readonly candidateSha: string;
  readonly mergeSha: string; readonly treeSha: string; readonly artifactDigest: string;
};
export type IntegrationReview = IntegrationPins & { readonly receiptId: string; readonly reviewerSessionId: string; readonly accepted: boolean; readonly unresolvedFindings: number };
export type IntegrationCommandResult = { readonly exitCode: number; readonly durationMs: number; readonly receiptId: string; readonly commandDigest: string; readonly errorCount: number };
export type IntegrationContext = { readonly rootPath: string; readonly deadline: number; readonly job: SelfEditJob; readonly signal?: AbortSignal };
export type FinalCommitProof = IntegrationPins & {
  readonly proofId: string; readonly target: SelfEditTarget; readonly trialPath: string; readonly artifact: SelfEditArtifact;
  readonly deploymentRoot: string;
  readonly trialWorkspace: SelfEditTrialWorkspace; readonly finalReviewer: SelfEditChildBinding;
  readonly expiresAt: string; readonly commandDigest: string; readonly authorizationDigest: string; readonly policyDigest: string;
  readonly gates: readonly IntegrationCommandResult[]; readonly review: IntegrationReview; readonly approval: Approval;
  readonly usage: Extract<SelfEditUsageResult, { state: typeof SelfEditUsageState.Priced }>;
};
export type IntegrationPorts = {
  /** Existing canonical service/UoW owner. apply must COMMIT before returning; read returns committed current state. */
  readonly read: () => Promise<SelfEditJob>;
  readonly apply: (event: SelfEditEvent) => Promise<SelfEditJob>;
  readonly trialRoot: string;
  readonly proofRoot: string;
  readonly deploymentRoot: string;
  readonly policy: () => SelfEditPolicy;
  readonly usage: (job: SelfEditJob) => Promise<SelfEditUsageResult>;
  /** Existing scoped execution owner: exact authorized argv, isolated env/storage, bounded and screened output. */
  readonly run: (command: SelfEditCommandScope, context: IntegrationContext) => Promise<IntegrationCommandResult>;
  /** Artifact must have been produced by the authorized command manifest, inside the detached trial. */
  readonly artifact: (context: IntegrationContext) => string | SelfEditArtifact;
  readonly review: (pins: IntegrationPins, context: IntegrationContext) => Promise<IntegrationReview>;
  readonly approval: ApprovalChannel;
  readonly git?: GitRunner;
  readonly now?: () => number;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const equalPath = (a: string, b: string) => normalizePath(a) === normalizePath(b);
function inside(root: string, path: string): string {
  const actual = canonical(path); const rel = relative(canonical(root), actual);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new IntegrationRefused("integration_path_outside_owner");
  return actual;
}
function writeReceipt(path: string, value: unknown): void {
  const next = `${path}.next`; const fd = openSync(next, "wx", 0o600);
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(next, path);
}
/** Local Git effects only; job transitions/publication remain in the canonical service, not in an additional actor. */
export class SelfEditIntegrationAdapter {
  private readonly git: GitRunner;
  private readonly now: () => number;
  private readonly sourceGit: SelfEditSourceGit;
  constructor(private readonly ports: IntegrationPorts) {
    this.git = trustedWorktreeGit(ports.git); this.now = ports.now ?? Date.now;
    canonical(ports.trialRoot); canonical(ports.proofRoot);
    this.sourceGit = new SelfEditSourceGit(ports.deploymentRoot);
  }
  async verifyCandidate(signal?: AbortSignal): Promise<SelfEditJob> {
    const job = await this.read();
    if (job.phase !== P.Verifying) throw new IntegrationRefused("integration_wrong_phase");
    try {
      this.candidate(job, job.candidate.workspace.rootPath, job.candidate.candidateSha);
      await this.commands(job, job.candidate.workspace.rootPath, signal);
      this.candidate(job, job.candidate.workspace.rootPath, job.candidate.candidateSha);
      return this.fact(job, { kind: E.GatesPassed, payload: {} });
    } catch (error) { return this.failOwned(job, error); }
  }
  async acceptCandidateReview(submitted: SelfEditChildRunReceipt): Promise<SelfEditJob> {
    const receipt = structuredClone(submitted);
    const job = await this.read();
    if (job.phase !== P.Reviewing || job.reviewer.state !== SelfEditChildState.Bound || receipt.childSessionId !== job.reviewer.binding.childSessionId || receipt.workspaceId !== job.candidate.workspace.workspaceId) throw new IntegrationRefused("integration_candidate_review_rejected");
    try {
      const review = candidateReviewReport(receipt, { jobId: job.jobId, attempt: job.attempt, candidateSha: job.candidate.candidateSha });
      this.candidate(job, job.candidate.workspace.rootPath, job.candidate.candidateSha);
      if (!review.accepted && review.unresolvedFindings === 0) throw new IntegrationRefused("integration_candidate_review_unconfirmed");
      return this.fact(job, { kind: review.accepted ? E.ReviewAccepted : E.ChangesRequested, payload: {} });
    } catch (error) { return this.failOwned(job, error); }
  }
  async prove(signal?: AbortSignal): Promise<FinalCommitProof> {
    let job = await this.read();
    if (job.phase !== P.Integrating) throw new IntegrationRefused("integration_wrong_phase");
    const candidate = job.candidate;
    this.candidate(job, candidate.workspace.rootPath, candidate.candidateSha);
    const baseSha = this.base(job);
    const reservation = join(canonical(this.ports.trialRoot), `${job.jobId}-${job.attempt}`);
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(job.jobId) || existsSync(reservation)) throw new IntegrationRefused("integration_trial_requires_reconciliation");
    mkdirSync(reservation, { mode: 0o700 }); const trialPath = join(reservation, basename(candidate.workspace.rootPath));
    const owner = { jobId: job.jobId, attempt: job.attempt, target: job.target, baseSha, candidateSha: candidate.candidateSha, trialPath };
    const trialWorkspace: SelfEditTrialWorkspace = { workspaceId: `${job.jobId}-${job.attempt}`, rootPath: trialPath, branch: null, receiptId: digest(owner) };
    writeReceipt(join(reservation, "owner.json"), owner);
    try {
      await this.current(job, signal);
      this.git(["worktree", "add", "--detach", trialPath, baseSha], job.target.baseCheckout);
      this.clean(trialPath);
      try { this.safeMerge(trialPath, ["-c", "user.name=SelfEdit", "-c", "user.email=self-edit@local.invalid", "merge", "--no-ff", "--no-edit", candidate.candidateSha]); }
      catch (error) { if (error instanceof IntegrationRefused) throw error; throw new IntegrationRefused("integration_merge_conflicted"); }
      this.clean(trialPath);
      const mergeSha = this.git(["rev-parse", "HEAD^{commit}"], trialPath);
      const treeSha = this.git(["rev-parse", "HEAD^{tree}"], trialPath);
      this.git(["merge-base", "--is-ancestor", baseSha, mergeSha], trialPath);
      this.git(["merge-base", "--is-ancestor", candidate.candidateSha, mergeSha], trialPath);
      job = await this.fact(job, { kind: E.IntegrationCommitted, payload: { integrationBaseSha: baseSha, mergeSha, treeSha, trialWorkspace } });
      if (job.phase !== P.Proving) throw new IntegrationRefused("integration_stale_job");
      const beforeReview = job;
      const gates = await this.commands(job, trialPath, signal);
      const context = this.context(job, trialPath, signal);
      const submitted = this.ports.artifact(context);
      const artifact = selfEditArtifactSchema.parse(typeof submitted === "string" ? { kind: SelfEditArtifactKind.File, path: submitted } : submitted);
      artifact.path = inside(trialPath, artifact.path);
      const pins: IntegrationPins = { jobId: job.jobId, attempt: job.attempt, baseSha, candidateSha: candidate.candidateSha, mergeSha, treeSha, artifactDigest: selfEditArtifactDigest(artifact) };
      const report = await this.bounded(Math.min(600000, context.deadline - this.now()), signal, scoped => this.ports.review(Object.freeze({ ...pins }), { ...context, signal: scoped }));
      const reviewedJob = await this.read();
      if (reviewedJob.phase !== P.Proving || reviewedJob.finalReviewer.state !== SelfEditChildState.Bound || reviewedJob.attempt !== beforeReview.attempt ||
        reviewedJob.revision !== beforeReview.revision + 1 || reviewedJob.leaseGeneration !== beforeReview.leaseGeneration || !isDeepStrictEqual(reviewedJob.integration, beforeReview.integration) ||
        reviewedJob.finalReviewer.binding.childSessionId !== report?.reviewerSessionId) throw new IntegrationRefused("integration_final_reviewer_unbound");
      job = reviewedJob;
      if (!report || !Object.keys(pins).every(key => report[key as keyof IntegrationPins] === pins[key as keyof IntegrationPins]) ||
        !/^[a-zA-Z0-9_.:-]{1,128}$/.test(report.receiptId) || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(report.reviewerSessionId) || report.reviewerSessionId === candidate.builder.childSessionId || report.reviewerSessionId === job.sessionId ||
        report.accepted !== true || report.unresolvedFindings !== 0) throw new IntegrationRefused("integration_final_review_rejected");
      const review: IntegrationReview = { ...pins, receiptId: report.receiptId, reviewerSessionId: report.reviewerSessionId, accepted: true, unresolvedFindings: 0 };
      await this.current(job, signal); this.clean(trialPath);
      if (this.git(["rev-parse", "HEAD^{commit}"], trialPath) !== mergeSha || selfEditArtifactDigest(artifact) !== pins.artifactDigest) throw new IntegrationRefused("integration_review_changed_artifact");
      const policy = structuredClone(this.ports.policy());
      const diffStat = parseDiffStat(this.git(["diff", "--stat", baseSha, mergeSha], trialPath));
      diffStat.paths = this.git(["diff", "--name-only", "-z", baseSha, mergeSha], trialPath).split("\0").filter(Boolean);
      if (diffStat.paths.some(path => /[\x00-\x1f\x7f]/.test(path))) throw new IntegrationRefused("integration_invalid_diff_path");
      diffStat.files = diffStat.paths.length;
      const usage = structuredClone(await this.ports.usage(job));
      if (usage.state !== SelfEditUsageState.Priced || !isDecimalUsd(usage.costUsd)) throw new IntegrationRefused("integration_usage_unavailable");
      await this.current(job, signal);
      const bundle: ProofBundle = { sha: mergeSha, base: baseSha, worktree: trialPath, createdAt: new Date(this.now()).toISOString(),
        gates: gates.map((g, i) => ({ id: `command_${i}`, status: g.exitCode === 0 ? "PASS" : "FAIL", seconds: g.durationMs / 1000 })),
        golden: { reportMd: null, status: "NOT RUN" }, webview2: null, candidateLog: { errorCount: 0, warnCount: 0, lines: [], problems: [] },
        costUsd: usage.costUsd, costAsOf: { parentTurnId: usage.asOfParentTurnId, parentSeq: usage.asOfParentSeq, turnCount: usage.turnIds.length },
        diffStat, protectedTouched: protectedTouched(diffStat.paths), approval: null };
      const approved = await requestApproval({ bundle, policy, channel: this.ports.approval, now: () => new Date(this.now()), newId: randomUUID,
        context: { ...pins, sessionId: job.sessionId, policyDigest: digest(policy) },
        timeoutMs: Math.max(1, Math.min(600000, Date.parse(job.deadline) - this.now())) });
      if (!approved.approved) throw new IntegrationRefused("integration_policy_rejected");
      await this.current(job, signal);
      const body = { ...pins, target: job.target, trialPath, trialWorkspace, finalReviewer: reviewedJob.finalReviewer.binding, artifact, deploymentRoot: canonical(this.ports.deploymentRoot),
        expiresAt: new Date(Math.min(Date.parse(job.deadline), this.now() + 15 * 60_000)).toISOString(), commandDigest: digest(job.authorization.commands),
        authorizationDigest: digest(job.authorization), policyDigest: digest(policy), gates, review, usage, approval: approved.approval };
      const proof: FinalCommitProof = { ...body, proofId: digest(body) };
      writeReceipt(join(canonical(this.ports.proofRoot), `${proof.proofId}.json`), proof);
      await this.fact(job, { kind: E.FinalProofAccepted, payload: { proofId: proof.proofId, reviewId: review.receiptId, artifactDigest: proof.artifactDigest, expiresAt: proof.expiresAt } });
      return proof;
    } catch (error) { return this.failOwned(job, error); }
  }
  /** Durable Promoting is the intent. Never repeat a Promoting effect; call reconcileSource after interruption. */
  async promote(fence: NativePromotionFence, signal?: AbortSignal): Promise<SelfEditJob> {
    let step: IntegrationPromotionStep = IntegrationPromotionStep.Fence;
    try {
    const job = await this.read();
    if (job.phase !== P.AwaitingPromotion || !job.authorization.localMerge) throw new IntegrationRefused("integration_wrong_phase");
    this.assertFence(job, fence); await fence.assert(this.owner(job));
    step = IntegrationPromotionStep.GoldenLock;
    return await withGoldenPromotionFence(job.target.baseCheckout, async () => {
      step = IntegrationPromotionStep.Proof;
      const proof = this.proof(job);
      step = IntegrationPromotionStep.Pin;
      await fence.pinFile(join(this.ports.proofRoot, `${proof.proofId}.json`));
      inside(proof.trialPath, proof.artifact.path);
      for (const artifact of selfEditArtifactFiles(proof.artifact)) await fence.pinFile(artifact.path);
      step = IntegrationPromotionStep.Validate;
      this.validateProof(job, proof);
      step = IntegrationPromotionStep.Base;
      const actualBase = this.base(job);
      if (actualBase !== proof.baseSha) return this.fact(job, { kind: E.BaseAdvanced, payload: {} });
      step = IntegrationPromotionStep.Confirm;
      await this.current(job, signal); await fence.assert(this.owner(job));
      step = IntegrationPromotionStep.Prepare;
      const sourceIntentId = await this.sourceGit.prepare(job, proof, fence);
      let promoting: SelfEditJob;
      step = IntegrationPromotionStep.Authorize;
      try { promoting = await this.fact(job, { kind: E.PromotionAuthorized, payload: { leaseGeneration: fence.receipt.generation, leaseReceiptId: fence.receipt.receiptId, sourceIntentId } }); }
      catch (error) { await this.sourceGit.abandon(sourceIntentId, fence); throw error; }
      // Re-read after the intent transaction. Any uncertain Git result stays Promoting for observation, never rollback/reset/retry.
      step = IntegrationPromotionStep.Confirm;
      await this.current(promoting, signal); this.validateProof(promoting, proof);
      if (this.base(promoting) !== proof.baseSha) throw new IntegrationRefused("integration_base_changed_after_intent");
      await fence.assert(this.owner(promoting));
      step = IntegrationPromotionStep.Execute;
      this.assertMergeCallbacks(promoting.target.baseCheckout);
      const sourceMergeReceiptId = await this.sourceGit.execute(sourceIntentId, promoting, fence, signal);
      if (this.base(promoting) !== proof.mergeSha || this.git(["write-tree"], promoting.target.baseCheckout) !== proof.treeSha) throw new IntegrationRefused("integration_ff_uncertain");
      const merged = await this.fact(promoting, { kind: E.BaseFastForwarded, payload: { sourceMergeReceiptId } });
      step = IntegrationPromotionStep.Settle;
      return merged;
    });
    } catch (error) {
      if (error instanceof IntegrationRefused) throw error;
      throw new IntegrationPromotionRefused(step);
    }
  }
  async reconcileSource(fence: NativePromotionFence): Promise<SelfEditJob> {
    const job = await this.read();
    const checkpoint = job.phase === P.Promoting ? job : (job.phase === P.Blocked || job.phase === P.Cancelling) && job.checkpoint.phase === P.Promoting ? job.checkpoint : null;
    if (!checkpoint) throw new IntegrationRefused("integration_reconciliation_phase");
    this.assertFence(job, fence); await fence.assert(this.owner(job));
    const proof = this.readProof(checkpoint.proof.proofId);
    let outcome: "merged" | "unchanged" | "unknown" = "unknown";
    try {
      if (this.sourceGit.observe(checkpoint.sourceIntentId, job) !== "stopped") throw new IntegrationRefused("integration_source_exit_unconfirmed");
      const current = this.base(job);
      const tree = this.git(["write-tree"], job.target.baseCheckout);
      if (current === proof.mergeSha && tree === proof.treeSha) outcome = "merged";
      else if (current === proof.baseSha && tree === this.git(["rev-parse", `${proof.baseSha}^{tree}`], job.target.baseCheckout)) outcome = "unchanged";
    } catch { /* Dirty, in-progress, unknown identity or uncertain index is not evidence of an unapplied merge. */ }
    const receiptId = digest({ proofId: proof.proofId, sourceIntentId: checkpoint.sourceIntentId, outcome, lease: fence.receipt.receiptId });
    const reconciled = await this.fact(job, { kind: E.SourceReconciled, payload: { outcome, receiptId, leaseGeneration: fence.receipt.generation, leaseReceiptId: fence.receipt.receiptId } });
    return reconciled.phase === P.Cancelling ? this.fact(reconciled, { kind: E.CancellationVerified, payload: { resultReceiptId: receiptId, sourceMerged: outcome === "merged" } }) : reconciled;
  }
  private proof(job: Extract<SelfEditJob, { phase: "awaiting_promotion" | "promoting" }>): FinalCommitProof { return this.readProof(job.proof.proofId); }
  private readProof(id: string): FinalCommitProof {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new IntegrationRefused("integration_proof_identity");
    try {
      const value = JSON.parse(readFileSync(inside(this.ports.proofRoot, join(this.ports.proofRoot, `${id}.json`)), "utf8")) as FinalCommitProof;
      const { proofId, ...body } = value;
      if (proofId !== id || digest(body) !== id || value.usage?.state !== SelfEditUsageState.Priced || !isDecimalUsd(value.usage.costUsd) ||
        value.usage.totals?.costUsd !== value.usage.costUsd || value.usage.totals.unpricedMessages !== 0 || !value.usage.turnIds?.includes(value.usage.asOfParentTurnId) ||
        !Number.isSafeInteger(value.usage.asOfParentSeq) || value.usage.asOfParentSeq < 0) throw new Error("changed_proof");
      return value;
    }
    catch { throw new IntegrationRefused("integration_proof_missing"); }
  }
  private validateProof(job: SelfEditJob, proof: FinalCommitProof): void {
    const gates = this.gateCommands(job);
    if ((job.phase !== P.AwaitingPromotion && job.phase !== P.Promoting) || proof.jobId !== job.jobId || proof.attempt !== job.attempt ||
      !isDeepStrictEqual(proof.target, job.target) || proof.proofId !== job.proof.proofId || proof.mergeSha !== job.proof.mergeSha || proof.treeSha !== job.proof.treeSha ||
      proof.baseSha !== job.proof.integrationBaseSha || proof.candidateSha !== job.proof.candidateSha || proof.artifactDigest !== job.proof.artifactDigest || !equalPath(proof.deploymentRoot, canonical(this.ports.deploymentRoot)) ||
      proof.review.receiptId !== job.proof.reviewId || proof.review.accepted !== true || proof.review.unresolvedFindings !== 0 ||
      !isDeepStrictEqual(proof.trialWorkspace, job.proof.trialWorkspace) || !isDeepStrictEqual(proof.finalReviewer, job.proof.finalReviewer) ||
      proof.expiresAt !== job.proof.expiresAt || this.now() >= Date.parse(proof.expiresAt) || proof.commandDigest !== digest(job.authorization.commands) ||
      proof.authorizationDigest !== digest(job.authorization) || proof.policyDigest !== digest(this.ports.policy()) || proof.gates.length !== gates.length ||
      proof.gates.some((g, i) => g.exitCode !== 0 || !g.receiptId?.trim() || g.errorCount !== 0 || g.commandDigest !== integrationCommandDigest(gates[i]!) || !Number.isFinite(g.durationMs) || g.durationMs < 0 || g.durationMs > gates[i]!.timeoutMs) ||
      !["approved", "auto_approved"].includes(proof.approval.decision) ||
      !Object.keys(proof.review).filter(key => key in proof && key !== "receiptId").every(key => proof.review[key as keyof IntegrationPins] === proof[key as keyof IntegrationPins])) throw new IntegrationRefused("integration_stale_proof");
    this.candidate(job, job.proof.workspace.rootPath, proof.candidateSha);
    this.clean(proof.trialPath);
    if (!equalPath(canonical(proof.trialPath), inside(this.ports.trialRoot, proof.trialPath)) || this.git(["rev-parse", "HEAD^{commit}"], proof.trialPath) !== proof.mergeSha ||
      this.git(["rev-parse", "HEAD^{tree}"], proof.trialPath) !== proof.treeSha || selfEditArtifactDigest({ ...proof.artifact, path: inside(proof.trialPath, proof.artifact.path) }) !== proof.artifactDigest) throw new IntegrationRefused("integration_tampered_proof");
  }
  private async commands(job: SelfEditJob, rootPath: string, signal?: AbortSignal): Promise<IntegrationCommandResult[]> {
    if (job.authorization.executionMode !== "trusted_same_user") throw new IntegrationRefused("integration_boundary_unavailable");
    const result: IntegrationCommandResult[] = [];
    for (const command of this.gateCommands(job)) {
      await this.current(job, signal);
      const gate = await this.bounded(Math.min(command.timeoutMs, Date.parse(job.deadline) - this.now()), signal, scoped => this.ports.run(Object.freeze({ purpose: command.purpose, argv: Object.freeze([...command.argv]), timeoutMs: command.timeoutMs }), this.context(job, rootPath, scoped)));
      if (!gate || gate.exitCode !== 0 || !gate.receiptId?.trim() || gate.errorCount !== 0 || gate.commandDigest !== integrationCommandDigest(command) || !Number.isFinite(gate.durationMs) || gate.durationMs < 0 || gate.durationMs > command.timeoutMs) throw new IntegrationRefused("integration_gate_failed");
      result.push({ exitCode: gate.exitCode, durationMs: gate.durationMs, receiptId: gate.receiptId, commandDigest: gate.commandDigest, errorCount: gate.errorCount });
    }
    await this.current(job, signal); return result;
  }
  private gateCommands(job: SelfEditJob): readonly SelfEditCommandScope[] {
    if (job.authorization.commands.some(command => !Object.values(SelfEditCommandPurpose).includes(command.purpose))) throw new IntegrationRefused("integration_command_scope_invalid");
    const gates = job.authorization.commands.filter(command => command.purpose === SelfEditCommandPurpose.Gate);
    if (!gates.length) throw new IntegrationRefused("integration_gate_required");
    return gates;
  }
  private context(job: SelfEditJob, rootPath: string, signal?: AbortSignal): IntegrationContext { return Object.freeze({ job: structuredClone(job), rootPath, deadline: Date.parse(job.deadline), signal }); }
  private async bounded<T>(timeoutMs: number, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (timeoutMs <= 0 || signal?.aborted) throw new IntegrationRefused("integration_cancelled_or_expired");
    const stop = new AbortController();
    const cancel = () => stop.abort(); signal?.addEventListener("abort", cancel, { once: true });
    let timer: ReturnType<typeof setTimeout>;
    const expired = new Promise<never>((_, reject) => {
      const fail = () => { stop.abort(); reject(new IntegrationRefused("integration_cancelled_or_expired")); };
      timer = setTimeout(fail, timeoutMs); stop.signal.addEventListener("abort", () => reject(new IntegrationRefused("integration_cancelled_or_expired")), { once: true });
    });
    try { return await Promise.race([work(stop.signal), expired]); }
    finally { clearTimeout(timer!); signal?.removeEventListener("abort", cancel); }
  }
  private owner(job: SelfEditJob) { return { jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId }; }
  private assertFence(job: SelfEditJob, fence: NativePromotionFence): void {
    if (!(fence instanceof NativePromotionFence) || !equalPath(dirname(fence.receipt.sourceRoot), canonical(job.target.repoIdentity)) || !equalPath(fence.receipt.deploymentRoot, canonical(this.ports.deploymentRoot)) || fence.receipt.generation <= job.leaseGeneration) throw new IntegrationRefused("integration_fence_mismatch");
  }
  private candidate(job: SelfEditJob, root: string, sha: string): void {
    canonical(root); this.clean(root);
    if (!equalPath(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], root), job.target.repoIdentity) ||
      this.git(["rev-parse", "HEAD^{commit}"], root) !== sha) throw new IntegrationRefused("integration_candidate_changed");
    const branch = job.phase === P.Verifying || job.phase === P.Reviewing || job.phase === P.Integrating ? job.candidate.workspace.branch : job.phase === P.Proving ? job.integration.workspace.branch : job.phase === P.AwaitingPromotion || job.phase === P.Promoting ? job.proof.workspace.branch : null;
    if (!branch || this.git(["symbolic-ref", "--quiet", "HEAD"], root) !== `refs/heads/${branch}`) throw new IntegrationRefused("integration_candidate_binding");
    this.git(["merge-base", "--is-ancestor", job.target.capturedBaseSha, sha], root);
  }
  private safeMerge(root: string, args: readonly string[]): string {
    this.assertMergeCallbacks(root);
    return this.git(args, root);
  }
  private assertMergeCallbacks(root: string): void {
    if (this.git(["config", "--includes", "--name-only", "--list"], root).split(/\r?\n/).some(name => /^merge\..*\.driver$/i.test(name))) throw new IntegrationRefused("integration_external_merge_driver");
  }
  private base(job: SelfEditJob): string {
    const { target } = job; canonical(target.baseCheckout); canonical(target.repoIdentity);
    this.git(["check-ref-format", target.baseRef], target.baseCheckout);
    if (!target.baseRef.startsWith("refs/heads/") || this.git(["symbolic-ref", "--quiet", "HEAD"], target.baseCheckout) !== target.baseRef ||
      !equalPath(this.git(["rev-parse", "--show-toplevel"], target.baseCheckout), target.baseCheckout) ||
      !equalPath(this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], target.baseCheckout), target.repoIdentity)) throw new IntegrationRefused("integration_base_identity");
    const matches = listWorktrees(target.baseCheckout, this.git).filter(w => w.branch === target.baseRef.slice("refs/heads/".length));
    if (matches.length !== 1 || !equalPath(matches[0]!.path, target.baseCheckout)) throw new IntegrationRefused("integration_foreign_checkout");
    this.clean(target.baseCheckout);
    const sha = this.git(["rev-parse", "HEAD^{commit}"], target.baseCheckout);
    if (sha !== this.git(["rev-parse", `${target.baseRef}^{commit}`], target.baseCheckout)) throw new IntegrationRefused("integration_base_moved");
    return sha;
  }
  private clean(root: string): void {
    if (this.git(["status", "--porcelain=v1", "--untracked-files=all"], root)) throw new IntegrationRefused("integration_dirty_checkout");
    for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG"]) {
      const path = this.git(["rev-parse", "--git-path", marker], root);
      if (existsSync(isAbsolute(path) ? path : resolve(root, path))) throw new IntegrationRefused("integration_operation_in_progress");
    }
  }
  private async current(job: SelfEditJob, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || this.now() >= Date.parse(job.deadline)) throw new IntegrationRefused("integration_cancelled_or_expired");
    const stored = await this.read();
    if (stored.jobId !== job.jobId || stored.attempt !== job.attempt || stored.revision !== job.revision || stored.phase !== job.phase || stored.leaseGeneration !== job.leaseGeneration) throw new IntegrationRefused("integration_stale_job");
  }
  private async fact(job: SelfEditJob, fact: SelfEditFact): Promise<SelfEditJob> {
    return structuredClone(await this.ports.apply({ ...fact, eventId: randomUUID(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision,
      leaseGeneration: job.leaseGeneration, occurredAt: new Date(this.now()).toISOString() }));
  }
  private async read(): Promise<SelfEditJob> { return structuredClone(await this.ports.read()); }
  private async failOwned(job: SelfEditJob, error: unknown): Promise<never> {
    const code = error instanceof IntegrationRefused ? error.code : "integration_effect_failed";
    const current = await this.read();
    const ownedBinding = current.phase === P.Proving && job.phase === P.Proving && current.revision === job.revision + 1 &&
      current.finalReviewer.state === SelfEditChildState.Bound && isDeepStrictEqual(current.integration, job.integration);
    if (current.jobId === job.jobId && current.attempt === job.attempt && (current.revision === job.revision || ownedBinding) &&
      (current.phase === P.Verifying || current.phase === P.Reviewing || current.phase === P.Integrating || current.phase === P.Proving)) await this.fact(current, { kind: E.StepFailed, payload: { failureCode: code } });
    throw new IntegrationRefused(code);
  }
}
