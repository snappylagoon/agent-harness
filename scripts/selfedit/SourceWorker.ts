/** Private native-owned source-process entry. A result is diagnostic; only canonical facts and native exit authorize handoff. */
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { AiCallerKind, SelfEditPhase as P, SelfEditChildState as CS, SelfEditParentPolicyState as PS, selfEditCallerOf, selfEditSourceMerged, selfEditDeploymentId } from "@agent-harness/core";
import type { SelfEditChildBinding, SelfEditJob } from "@agent-harness/core";
import { HELD_TURN_STATES, sessionTurnStateTerminal } from "@agent-harness/sessions";
import { noLinks, trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import type { CapturedPreparation, SelfEditPreparationReceipt } from "@agent-harness/sessions/selfedit";
import { selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import { observeSelfEditOperation, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import { createHostSelfEditPreparation } from "@agent-harness/host/selfedit/Preparation";
import { createSelfEditRuntime } from "@agent-harness/host/selfedit/Runtime";
import type { SelfEditRuntime, SelfEditRuntimeOptions } from "@agent-harness/host/selfedit/Runtime";
import type { HostOptions } from "@agent-harness/host";
import { bundledOptions } from "@agent-harness/api/Modules";
import { NativeManagedOwner } from "./ManagedOwner";
import { reserveSelfEditChild, canonicalSelfEditPath } from "./Lock";
import { observeSelfEditJobs } from "./Observe";
import { busApprovalChannel } from "./Approval";
import { validatePolicy } from "./Policy";
import { SelfEditArtifactKind, scriptBundleFiles } from "./Artifacts";
import { swapDigest } from "./SwapFiles";
import { runSelfEditSource, SELF_EDIT_CONFIGURATION_DIGEST_METADATA } from "./Source";

const text = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/), digest = z.string().regex(/^[a-f0-9]{64}$/), positive = z.number().int().positive().safe();
const file = z.strictObject({ path: text, digest });
const processIdentity = z.strictObject({ pid: positive, createdAt: z.string().regex(/^[0-9]{1,24}$/) });
const controller = z.strictObject({ launchId: text, generation: positive, process: processIdentity });
const sourceOperation = z.strictObject({ directory: text, intent: file });
const directories = z.strictObject({ sourceRoot: text, deploymentRoot: text, sourceDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/),
  deploymentDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/), deploymentId: text })
  .refine(value => { try { return value.deploymentId === selfEditDeploymentId(value.deploymentDirectoryFileId); } catch { return false; } });
export const sourceWorkerCustodySchema = z.strictObject({ helper: z.strictObject({ program: text, digest }), pipeName: z.string().regex(/^[A-Za-z0-9-]{1,100}$/),
  lease: z.strictObject({ sourceGeneration: positive, generation: positive, owner: processIdentity }),
  roots: z.strictObject({ sourceRoot: text, deploymentRoot: text, sourceFileId: z.string().regex(/^[a-f0-9]{48}$/), deploymentFileId: z.string().regex(/^[a-f0-9]{48}$/) }), directories, controller });
export { file as sourceWorkerFileReferenceSchema, processIdentity as sourceWorkerProcessSchema, sourceOperation as sourceWorkerOperationSchema };
export const sourceWorkerEnvelopeSchema = z.strictObject({ version: z.literal(1), kind: z.literal("source_job"), jobId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/), startAttempt: positive,
  tenant: text, deploymentId: text, config: file, launch: z.strictObject({ manifest: file }),
  custody: sourceWorkerCustodySchema,
  operation: sourceOperation,
  mode: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("initial") }), z.strictObject({ kind: z.literal("resume"), priorSource: sourceOperation.extend({ controller }) })]), outputPath: text })
  .refine(value => value.deploymentId === value.custody.directories.deploymentId);
export type SourceWorkerEnvelope = z.infer<typeof sourceWorkerEnvelopeSchema>;
export const sourceWorkerResultSchema = z.strictObject({ version: z.literal(1), kind: z.literal("source_result"), jobId: text, attempt: positive, revision: z.number().int().nonnegative().safe(), phase: z.enum(P), sourceMerged: z.boolean().nullable(), process: processIdentity });
export type SourceWorkerResult = z.infer<typeof sourceWorkerResultSchema>;

export function assertSourceWorkerLaunchFlags(flags: readonly string[]): void {
  if (!flags.includes("--no-install") || !flags.includes("--no-env-file")) throw new Error("source_worker_launch_flags_required");
}
async function verifiedLaunch(reference: { path: string; digest: string }) {
  await readSourceWorkerReference(reference);
  const bundle = scriptBundleFiles(reference.path);
  const expected = canonicalSelfEditPath(bundle.entryPath).toLowerCase();
  if (!process.argv[1] || canonicalSelfEditPath(process.argv[1]).toLowerCase() !== expected || canonicalSelfEditPath(import.meta.path).toLowerCase() !== expected) throw new Error("source_worker_launch_identity_invalid");
  return bundle;
}
/** Observer settlement is first; failure must not skip the runtime's bus/Host/reader teardown. */
export async function closeSourceWorkerResources(observer: { close(): Promise<void> } | undefined, runtime: Pick<SelfEditRuntime, "close"> | undefined): Promise<void> {
  let failed = false;
  try { await observer?.close(); } catch { failed = true; }
  try { await runtime?.close(); } catch { failed = true; }
  if (failed) throw new Error("source_worker_cleanup_unconfirmed");
}
const operationIntent = z.strictObject({ operationId: z.string().regex(/^[A-Za-z0-9-]{1,128}$/), jobName: text, jobId: text, attempt: positive, sessionId: text,
  owner: z.strictObject({ processId: positive, creationTime: z.string().regex(/^[0-9]{1,24}$/) }) });
const credentialName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
export const sourceWorkerConfigSchema = z.strictObject({ version: z.literal(1), hostOptions: z.record(z.string(), z.unknown()), storageUrl: text,
  git: z.strictObject({ program: text, digest }), source: z.strictObject({ repoName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/), builder: text, reviewer: text,
    artifactKind: z.enum(SelfEditArtifactKind), artifactRelativePath: text, permittedCredentialNames: z.array(credentialName).min(1).max(64),
    credentialNames: z.record(digest, z.array(credentialName).max(64)), sameUserExposureAccepted: z.literal(true), syncedExposureAccepted: z.boolean(), policy: file }) });
export type SourceWorkerConfig = z.infer<typeof sourceWorkerConfigSchema>;
const configAnchorSchema = z.strictObject({ version: z.literal(1), jobId: text, sessionId: text, callerId: text, callerKind: z.enum(AiCallerKind), digest });

function below(root: string, path: string): string {
  if (!isAbsolute(path)) throw new Error("source_worker_path_scope_invalid");
  const rel = relative(resolve(root), resolve(path));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("source_worker_path_scope_invalid");
  return resolve(path);
}
/** ACL/no-follow owner is shared with capture/secret handling; digest covers these exact bounded bytes. */
export async function readSourceWorkerReference(reference: { path: string; digest: string }, maximumBytes = 256 * 1024): Promise<unknown> {
  try {
    if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 1024 * 1024) throw new Error();
    reference = file.parse(reference); if (!isAbsolute(reference.path)) throw new Error();
    noLinks(reference.path); await trustedSecretFiles.verify(reference.path, reference.path);
    const fd = openSync(reference.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximumBytes || process.platform !== "win32" && (stat.mode & 0o777) !== 0o600) throw new Error();
      const bytes = readFileSync(fd);
      if (createHash("sha256").update(bytes).digest("hex") !== reference.digest) throw new Error();
      return JSON.parse(bytes.toString("utf8"));
    } finally { closeSync(fd); }
  } catch { throw new Error("source_worker_private_reference_invalid"); }
}

/** Serializable installer-captured existing Host settings only; executable modules are never read from JSON. */
export function sourceWorkerHostOptions(config: SourceWorkerConfig, envelope: Pick<SourceWorkerEnvelope, "tenant" | "custody">): SelfEditRuntimeOptions {
  const keys = new Set(["plugins", "tenant", "files", "trace", "workspaces", "workspaceFolders", "toolOutputDir", "snapshotsDir", "projects", "systemPrompt", "commands", "promptsDir", "agent", "catalogDelegates", "versions", "sessionAgents", "polling", "following", "seedSessionTypes", "secrets"]);
  const options = structuredClone(config.hostOptions);
  if (Object.keys(options).some(key => !keys.has(key)) || options.tenant !== envelope.tenant || !Array.isArray(options.plugins)) throw new Error("source_worker_host_configuration_invalid");
  const installed = bundledOptions();
  const rows = z.array(z.strictObject({ id: text, module: text, options: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional() })).min(1).max(128).parse(options.plugins);
  if (rows.some(row => !Object.hasOwn(installed.modules, row.module))) throw new Error("source_worker_module_not_installed");
  const storage = rows.filter(row => row.module === "@agent-harness/plugin-storage/Storage" && row.enabled !== false);
  if (storage.length !== 1 || storage[0]!.options?.["url"] !== config.storageUrl || !/^(?:sqlite|libsql|file):[A-Za-z]:[\\/]/.test(config.storageUrl)) throw new Error("source_worker_storage_scope_invalid");
  below(join(envelope.custody.roots.deploymentRoot, "data"), config.storageUrl.slice(config.storageUrl.indexOf(":") + 1));
  const scan = (value: unknown) => {
    if (value === null || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:approver|authorize)$/i.test(key)) throw new Error("source_worker_host_configuration_invalid");
      if (/^(?:api_?key|token|password|master_?key|secret|env)$/i.test(key) && !(key === "env" && child && typeof child === "object" && Object.keys(child).length === 0)) throw new Error("source_worker_credential_value_forbidden");
      scan(child);
    }
  };
  scan(options);
  // Keep the captured registry agent, grants, explicit tool/command caps and session bindings unchanged.
  return { ...options as HostOptions, ...installed, plugins: rows };
}

async function intentAt(reference: { path: string; digest: string }, directory: string): Promise<SelfEditOperationIntent> {
  const intent = operationIntent.parse(await readSourceWorkerReference(reference));
  if (resolve(reference.path) !== resolve(directory, `${intent.operationId}.intent.json`) || intent.jobName !== `Local\\selfedit-${intent.operationId}`) throw new Error("source_worker_operation_scope_invalid");
  return intent;
}
export { intentAt as readSourceWorkerOperation, below as sourceWorkerOwnedPath, operationIntent as sourceWorkerOperationIntentSchema };
function expectedController(observed: Awaited<ReturnType<NativeManagedOwner["observeController"]>>, expected: SourceWorkerEnvelope["custody"]["controller"], kind: "running" | "stopped"): void {
  if (observed.kind !== kind || !isDeepStrictEqual(observed.process, expected.process) || observed.generation !== expected.generation) throw new Error("source_worker_controller_unconfirmed");
}
/** Read-only native reference verification. Does not begin a job or prove caller membership/consumer exit. */
export async function verifySourceWorkerCustody(input: { custody: SourceWorkerEnvelope["custody"]; workingDirectory: string; signal: AbortSignal }): Promise<NativeManagedOwner> {
  const custody = sourceWorkerCustodySchema.parse(input.custody), workingDirectory = below(custody.roots.deploymentRoot, input.workingDirectory);
  noLinks(workingDirectory);
  const helper = canonicalSelfEditPath(custody.helper.program);
  if (swapDigest(helper) !== custody.helper.digest) throw new Error("source_worker_program_digest_invalid");
  const native = new NativeManagedOwner({ binary: helper, pipeName: custody.pipeName, privateWorkingDirectory: workingDirectory, lease: custody.lease,
    credential: async () => { throw new Error("source_worker_engine_credentials_unavailable"); } });
  await native.assert(input.signal);
  if (!isDeepStrictEqual(await native.currentLease(input.signal), custody.lease) || !isDeepStrictEqual(await native.roots(input.signal), custody.roots)) throw new Error("source_worker_custody_scope_invalid");
  const actual = await native.registeredDirectories(input.signal);
  if (!isDeepStrictEqual(actual, custody.directories) || canonicalSelfEditPath(actual.sourceRoot) !== canonicalSelfEditPath(custody.roots.sourceRoot) ||
    canonicalSelfEditPath(actual.deploymentRoot) !== canonicalSelfEditPath(custody.roots.deploymentRoot)) throw new Error("source_worker_directory_scope_invalid");
  expectedController(await native.observeController(custody.controller.launchId, input.signal), custody.controller, "running");
  return native;
}
async function canonical(runtime: SelfEditRuntime, envelope: SourceWorkerEnvelope): Promise<SelfEditJob> {
  await using unit = await runtime.validationStorage.unitOfWork();
  const job = await unit.selfEditJobs.get(envelope.tenant, envelope.jobId); await unit.commit();
  if (!job || job.tenant !== envelope.tenant || job.target.deploymentId !== envelope.deploymentId || envelope.startAttempt > job.attempt || Date.parse(job.deadline) <= Date.now()) throw new Error("source_worker_job_scope_invalid");
  selfEditCallerOf(job); return job;
}

/** Durable first parent metadata is authoritative; this private receipt can never replace it. */
async function originalConfiguration(runtime: SelfEditRuntime, envelope: SourceWorkerEnvelope, native: NativeManagedOwner, job: SelfEditJob, reservation: string): Promise<void> {
  const release = await reserveSelfEditChild(envelope.custody.helper.program, reservation, { jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId });
  try {
    if (!isDeepStrictEqual(job, await canonical(runtime, envelope))) throw new Error("source_worker_job_changed");
    const root = join(envelope.custody.roots.deploymentRoot, "jobs", job.jobId), path = join(root, "source-config.json");
    const expected = { version: 1 as const, jobId: job.jobId, sessionId: job.sessionId, callerId: job.callerId, callerKind: job.callerKind, digest: envelope.config.digest };
    if (envelope.mode.kind === "resume") {
      if (job.parentPolicy.state !== PS.Captured) throw new Error("source_worker_original_configuration_unavailable");
      await using unit = await runtime.validationStorage.unitOfWork();
      const original = await unit.turns.get(job.parentPolicy.parentTurnId), caller = original?.request["caller"];
      if (!original || original.tenant !== job.tenant || original.sessionId !== job.sessionId || original.externalRef !== selfEditParentRef(job.jobId, job.parentPolicy.startAttempt) ||
        original.metadata[SELF_EDIT_CONFIGURATION_DIGEST_METADATA] !== envelope.config.digest || typeof caller !== "object" || caller === null || !("id" in caller) || caller.id !== job.callerId || !("kind" in caller) || caller.kind !== job.callerKind) throw new Error("source_worker_original_configuration_unavailable");
      await unit.commit();
      if (!existsSync(path)) throw new Error("source_worker_original_configuration_unavailable");
    } else if (!existsSync(path)) {
      // A prior dispatch/capture is durable evidence of an earlier owner even before a child exists.
      if (job.phase !== P.Requested || job.parentPolicy.state !== PS.Uncaptured || existsSync(join(root, "capture.json")) || recordedIntents(join(root, "source")).some(path => resolve(path) !== resolve(envelope.operation.intent.path))) throw new Error("source_worker_original_configuration_unavailable");
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, JSON.stringify(expected)); fsyncSync(fd); } finally { closeSync(fd); }
    }
    const actual = configAnchorSchema.parse(await readSourceWorkerReference({ path, digest: swapDigest(path) }));
    if (!isDeepStrictEqual(actual, expected) || !isDeepStrictEqual(job, await canonical(runtime, envelope))) throw new Error("source_worker_original_configuration_unavailable");
    await native.pin(path, AbortSignal.timeout(10000));
  } finally { await release(); }
}
function recordedIntents(root: string, depth = 0, found: string[] = []): readonly string[] {
  if (!existsSync(root)) return found;
  noLinks(root);
  if (depth > 6) throw new Error("source_worker_consumer_bound_exceeded");
  const entries = readdirSync(root); if (entries.length + found.length > 512) throw new Error("source_worker_consumer_bound_exceeded");
  for (const name of entries) {
    const path = join(root, name), stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("source_worker_consumer_link");
    if (stat.isDirectory()) recordedIntents(path, depth + 1, found);
    else if (name.endsWith(".intent.json")) { if (!stat.isFile()) throw new Error("source_worker_consumer_kind"); found.push(path); }
  }
  return found;
}
function retainedBindings(job: SelfEditJob): readonly SelfEditChildBinding[] {
  switch (job.phase) {
    case P.Verifying: return [job.candidate.builder];
    case P.Reviewing: return [job.candidate.builder, ...(job.reviewer.state === CS.Bound ? [job.reviewer.binding] : [])];
    case P.Integrating: return [job.candidate.builder, job.candidate.reviewer];
    case P.Proving: return [job.integration.builder, job.integration.reviewer, ...(job.finalReviewer.state === CS.Bound ? [job.finalReviewer.binding] : [])];
    case P.AwaitingPromotion: return [job.proof.builder, job.proof.reviewer, job.proof.finalReviewer];
    default: throw new Error("source_worker_requires_reconciliation");
  }
}

/** Every consumer observation is real and read-only; absence of a local map is never evidence. */
async function stopped(runtime: SelfEditRuntime, envelope: SourceWorkerEnvelope, native: NativeManagedOwner, job: SelfEditJob, capture: CapturedPreparation, receipt?: SelfEditPreparationReceipt): Promise<void> {
  const before = await canonical(runtime, envelope);
  if (!isDeepStrictEqual(before, job)) throw new Error("source_worker_job_changed");
  await native.assert(AbortSignal.timeout(10000));
  expectedController(await native.observeController(envelope.custody.controller.launchId, AbortSignal.timeout(10000)), envelope.custody.controller, "running");
  const initial = envelope.mode.kind === "initial" && (job.phase === P.Requested || job.phase === P.Preparing || job.phase === P.Editing && job.builder.state === CS.Unbound);
  if (initial) {
    await using unit = await runtime.validationStorage.unitOfWork();
    const parent = await unit.turns.byExternalRef(job.tenant, selfEditParentRef(job.jobId, envelope.startAttempt));
    const caller = parent?.request["caller"];
    if (!parent || !HELD_TURN_STATES.includes(parent.state) || await unit.turns.holderOf(parent.id) !== runtime.host.worker || parent.tenant !== job.tenant || parent.sessionId !== job.sessionId ||
      typeof caller !== "object" || caller === null || !("id" in caller) || caller.id !== job.callerId || !("kind" in caller) || caller.kind !== job.callerKind || (await unit.sessions.childrenOf(job.sessionId)).length !== 0) throw new Error("source_worker_initial_parent_unconfirmed");
    await unit.commit();
  } else {
    if (envelope.mode.kind !== "resume" || job.parentPolicy.state !== PS.Captured || job.attempt > 64) throw new Error("source_worker_recovery_unconfirmed");
    const prior = envelope.mode.priorSource, old = await intentAt(prior.intent, prior.directory);
    if (old.jobId !== job.jobId || old.sessionId !== job.sessionId || old.attempt >= job.attempt || old.owner.processId !== prior.controller.process.pid || old.owner.creationTime !== prior.controller.process.createdAt || observeSelfEditOperation(old, prior.directory).state !== "stopped") throw new Error("source_worker_prior_source_unconfirmed");
    if (!isDeepStrictEqual(prior.controller, envelope.custody.controller)) expectedController(await native.observeController(prior.controller.launchId, AbortSignal.timeout(10000)), prior.controller, "stopped");
    const jobRoot = join(envelope.custody.roots.deploymentRoot, "jobs", job.jobId);
    for (const path of recordedIntents(join(jobRoot, "source"))) {
      if (resolve(path) === resolve(envelope.operation.intent.path)) continue;
      const intent = await intentAt({ path, digest: swapDigest(path) }, dirname(path));
      if (intent.jobId !== job.jobId || intent.sessionId !== job.sessionId || intent.attempt > job.attempt || observeSelfEditOperation(intent, dirname(path)).state !== "stopped") throw new Error("source_worker_prior_source_unconfirmed");
    }
    for (const root of ["source-effects", "io-effects"]) for (const path of recordedIntents(join(envelope.custody.roots.deploymentRoot, root))) {
      const intent = await intentAt({ path, digest: swapDigest(path) }, dirname(path));
      if (intent.jobId === job.jobId || observeSelfEditOperation(intent, dirname(path)).state !== "stopped") throw new Error("source_worker_requires_reconciliation");
    }
    const bindings = retainedBindings(job), sessions = new Set([job.sessionId, ...bindings.map(binding => binding.childSessionId)]);
    await using unit = await runtime.validationStorage.unitOfWork();
    for (const binding of bindings) {
      const child = await unit.sessions.get(binding.childSessionId), turn = await unit.turns.get(binding.childTurnId), project = await unit.sessionProjects.get(binding.childSessionId), parent = await unit.turns.get(binding.parentTurnId);
      if (!child || child.parentSessionId !== job.sessionId || child.parentTurnId !== binding.parentTurnId || child.parentCallId !== binding.parentCallId || !turn || !sessionTurnStateTerminal(turn.state) || await unit.turns.current(child.id) || !project || project.projectId !== binding.projectId || project.workspace !== binding.workspaceId || !parent || !sessionTurnStateTerminal(parent.state) || (await unit.sessions.childrenOf(child.id)).length !== 0 || binding.issueId !== job.issueId) throw new Error("source_worker_child_stop_unconfirmed");
    }
    const rows = await unit.sessions.childrenOf(job.sessionId);
    if (rows.some(child => !bindings.some(binding => binding.childSessionId === child.id))) throw new Error("source_worker_foreign_child_unconfirmed");
    await unit.commit();
    // Drop the reader lease before any native helper; do not hold journal/reader transactions over process waits.
    const directories = [join(capture.workspacesRoot, `selfedit-${job.jobId}`, "storage", "operations")];
    for (let attempt = 1; attempt <= job.attempt; attempt++) directories.push(join(capture.workspacesRoot, `${job.jobId}-${attempt}`, "storage", "operations"));
    let intents = 0;
    for (const directory of directories) {
      if (!existsSync(directory)) continue;
      noLinks(directory);
      const files = readdirSync(directory); if (files.length > 512) throw new Error("source_worker_consumer_bound_exceeded");
      for (const name of files.filter(name => name.endsWith(".intent.json"))) {
        const path = join(directory, name), intent = await intentAt({ path, digest: swapDigest(path) }, directory);
        if (intent.jobId !== job.jobId || intent.attempt > job.attempt || !sessions.has(intent.sessionId) || observeSelfEditOperation(intent, directory).state !== "stopped") throw new Error("source_worker_consumer_stop_unconfirmed");
        intents++;
      }
      for (const name of files.filter(name => name.endsWith(".command.json"))) {
        const path = join(directory, name), record = z.strictObject({ receiptId: text, commandDigest: digest, exitCode: z.number().int(), durationMs: z.number().nonnegative(), errorCount: z.number().int().nonnegative() }).parse(await readSourceWorkerReference({ path, digest: swapDigest(path) }));
        if (name !== `${record.receiptId}.command.json` || !files.includes(`${record.receiptId}.intent.json`)) throw new Error("source_worker_orphan_command_receipt");
      }
      for (const name of files.filter(name => name.endsWith(".json") && !name.endsWith(".intent.json") && !name.endsWith(".command.json"))) if (!files.includes(name.replace(/\.json$/, ".intent.json"))) throw new Error("source_worker_orphan_consumer_receipt");
    }
    if (intents === 0 || !receipt) throw new Error("source_worker_consumer_evidence_missing");
  }
  if (!isDeepStrictEqual(await canonical(runtime, envelope), job)) throw new Error("source_worker_job_changed");
}

/** Run only in the dedicated native-owned process: environment narrowing is process-wide. */
export async function runSourceWorker(envelopeReference: { path: string; digest: string }): Promise<void> {
  assertSourceWorkerLaunchFlags(process.execArgv);
  envelopeReference = file.parse(envelopeReference);
  const envelope = sourceWorkerEnvelopeSchema.parse(await readSourceWorkerReference(envelopeReference));
  const deployment = canonicalSelfEditPath(envelope.custody.roots.deploymentRoot), jobRoot = join(deployment, "jobs", envelope.jobId), sourceRoot = join(jobRoot, "source", String(envelope.startAttempt));
  for (const path of [envelopeReference.path, envelope.config.path, envelope.operation.directory, envelope.operation.intent.path, envelope.outputPath]) below(sourceRoot, path);
  if (envelope.mode.kind === "resume") {
    below(join(jobRoot, "source"), envelope.mode.priorSource.directory);
    below(envelope.mode.priorSource.directory, envelope.mode.priorSource.intent.path);
  }
  noLinks(dirname(envelope.outputPath));
  if (existsSync(envelope.outputPath)) throw new Error("source_worker_output_already_exists");
  const launch = await verifiedLaunch(envelope.launch.manifest);
  const signal = AbortSignal.timeout(30000);
  const native = await verifySourceWorkerCustody({ custody: envelope.custody, workingDirectory: jobRoot, signal });
  const ownIntent = await intentAt(envelope.operation.intent, envelope.operation.directory);
  if (ownIntent.jobId !== envelope.jobId || ownIntent.attempt !== envelope.startAttempt || ownIntent.owner.processId !== envelope.custody.controller.process.pid || ownIntent.owner.creationTime !== envelope.custody.controller.process.createdAt) throw new Error("source_worker_current_operation_invalid");
  // BEGIN is the existing unconditional controller Job Object membership proof.
  // Read-only custody/PIN replies alone never authorize opening captured storage.
  try { await native.beginJob(envelope.jobId, envelope.startAttempt, envelope.deploymentId, signal); }
  catch { throw new Error("source_worker_membership_unconfirmed"); }
  for (const file of launch.files) await native.pin(file.path, signal);
  if (!isDeepStrictEqual(await verifiedLaunch(envelope.launch.manifest), launch)) throw new Error("source_worker_launch_identity_invalid");
  const own = selfEditProcessIdentity();
  const config = sourceWorkerConfigSchema.parse(await readSourceWorkerReference(envelope.config));
  const options = sourceWorkerHostOptions(config, envelope), policy = validatePolicy(await readSourceWorkerReference(config.source.policy));
  below(jobRoot, config.source.policy.path);
  const helper = canonicalSelfEditPath(envelope.custody.helper.program), git = canonicalSelfEditPath(config.git.program);
  if (swapDigest(helper) !== envelope.custody.helper.digest || swapDigest(git) !== config.git.digest || !/^git(?:\.exe)?$/i.test(basename(git))) throw new Error("source_worker_program_digest_invalid");
  const root = process.env["SystemRoot"]; if (!root || !isAbsolute(root)) throw new Error("source_worker_system_root_required");
  for (const key of Object.keys(process.env)) delete process.env[key];
  process.env["SystemRoot"] = root; process.env["SystemDrive"] = resolve(root).slice(0, 2); process.env["PATH"] = dirname(git); process.env["PATHEXT"] = ".EXE";
  const resolvedGit = Bun.which("git", { PATH: dirname(git) });
  if (!resolvedGit || canonicalSelfEditPath(resolvedGit).toLowerCase() !== git.toLowerCase()) throw new Error("source_worker_git_resolution_invalid");
  for (const [path, expected] of [[envelopeReference.path, envelopeReference.digest], [envelope.config.path, envelope.config.digest], [envelope.operation.intent.path, envelope.operation.intent.digest], [config.source.policy.path, config.source.policy.digest], [helper, envelope.custody.helper.digest], [git, config.git.digest]] as const) {
    await native.pin(path, signal); if (swapDigest(path) !== expected) throw new Error("source_worker_pinned_reference_changed");
  }
  let runtime: SelfEditRuntime | undefined, observer: Awaited<ReturnType<typeof observeSelfEditJobs>> | undefined, observedFailure: unknown;
  let result: SelfEditJob | undefined;
  try {
    try { runtime = await createSelfEditRuntime(options); } catch { throw new Error("source_worker_runtime_open_unconfirmed"); }
    await runtime.host.withEnv(async env => { if (!env.redactor) throw new Error("source_worker_redactor_unavailable_at_boot"); });
    const active = runtime, initial = await canonical(active, envelope), caller = selfEditCallerOf(initial);
    if (ownIntent.attempt !== initial.attempt || ownIntent.sessionId !== initial.sessionId || envelope.startAttempt !== initial.attempt || join(canonicalSelfEditPath(initial.target.repoIdentity), "self-edit-source-owner").toLowerCase() !== envelope.custody.roots.sourceRoot.toLowerCase()) throw new Error("source_worker_job_operation_mismatch");
    if (envelope.mode.kind === "initial" ? initial.phase !== P.Requested : initial.parentPolicy.state !== PS.Captured) throw new Error("source_worker_initial_or_retained_authority_unavailable");
    if (envelope.mode.kind === "resume") retainedBindings(initial);
    observer = await observeSelfEditJobs({ bus: active.bus, tenant: initial.tenant, deploymentId: initial.target.deploymentId, unitOfWork: () => active.observerStorage.unitOfWork(), changed: () => {}, failed: error => { observedFailure = error; } });
    const preparationReservation = join(jobRoot, "preparation-reservation"), proofRoot = join(jobRoot, "proofs");
    for (const path of [preparationReservation, proofRoot]) { if (!existsSync(path)) mkdirSync(path, { mode: 0o700 }); noLinks(path); await trustedSecretFiles.restrictDirectory(path); }
    await originalConfiguration(active, envelope, native, initial, preparationReservation);
    const factory = createHostSelfEditPreparation({ host: active.host, caller, jobId: initial.jobId, captureRoot: join(deployment, "jobs"),
      exclusive: async (jobId, attempt, action) => { await native.assert(AbortSignal.timeout(10000)); const release = await reserveSelfEditChild(helper, preparationReservation, { jobId, attempt, deploymentId: initial.target.deploymentId }); try { return await action(); } finally { await release(); } },
      assertStopped: (job, capture, receipt) => stopped(active, envelope, native, job, capture, receipt) });
    const binding = await active.host.withEnv(env => env.uow.sessionProjects.get(initial.sessionId));
    if (!binding) throw new Error("source_worker_project_unavailable");
    const capture = envelope.mode.kind === "resume" ? await factory.load() : await factory.capture({ jobId: initial.jobId, projectId: binding.projectId, repoName: config.source.repoName,
      baseCheckout: initial.target.baseCheckout, baseRef: initial.target.baseRef, workspacesRoot: await active.host.withEnv(async env => {
        const project = await env.uow.projects.get(initial.tenant, binding.projectId); if (!project) throw new Error("source_worker_project_unavailable"); return join(project.rootPath, "workspaces");
      }), envSource: join(initial.target.baseCheckout, ".env"), permittedCredentialNames: config.source.permittedCredentialNames,
      sameUserExposureAccepted: config.source.sameUserExposureAccepted, syncedExposureAccepted: config.source.syncedExposureAccepted, executionMode: initial.authorization.executionMode }).catch(() => { throw new Error("source_worker_preparation_capture_unconfirmed"); });
    // Refuse invalid retained state before claiming a parent. This only validates an opaque
    // handle; credentials are opened later against the post-claim canonical fence.
    if (envelope.mode.kind === "resume") await factory.recover(capture, await canonical(active, envelope));
    const recovery = envelope.mode.kind === "resume" ? (job: SelfEditJob) => factory.recover(capture, job) : undefined;
    if (observedFailure) throw new Error("source_worker_observer_unconfirmed");
    result = await runSelfEditSource({ host: active.host, jobId: initial.jobId, startAttempt: envelope.startAttempt, preparation: factory.preparation, capture, configurationDigest: envelope.config.digest,
      ...(recovery ? { recovery } : {}), validationStorage: Object.create(active.validationStorage, { unitOfWork: { value: () => { if (observedFailure) throw new Error("source_worker_observer_unconfirmed"); return active.validationStorage.unitOfWork(); } } }),
      watch: observer.watch, nativeBinary: helper, deploymentRoot: deployment, proofRoot,
      builder: config.source.builder, reviewer: config.source.reviewer, artifactKind: config.source.artifactKind, artifactRelativePath: config.source.artifactRelativePath,
      credentialNames: config.source.credentialNames, policy, approval: busApprovalChannel(active.bus), resources: { kind: "managed", owner: native } });
    if (observedFailure) throw new Error("source_worker_observer_unconfirmed");
  } finally { await closeSourceWorkerResources(observer, runtime); }
  if (!result) throw new Error("source_worker_outcome_unconfirmed");
  const fd = openSync(envelope.outputPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, JSON.stringify(sourceWorkerResultSchema.parse({ version: 1, kind: "source_result", jobId: result.jobId, attempt: result.attempt, revision: result.revision, phase: result.phase, sourceMerged: selfEditSourceMerged(result), process: { pid: own.processId, createdAt: own.creationTime } }))); fsyncSync(fd); }
  finally { closeSync(fd); }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== "--envelope" || args[2] !== "--digest") throw new Error("source_worker_arguments_invalid");
    await runSourceWorker({ path: args[1]!, digest: args[3]! });
    process.exit(0);
  } catch (error) {
    const known = ["source_worker_directory_scope_invalid", "source_worker_private_reference_invalid", "source_worker_custody_scope_invalid", "source_worker_controller_unconfirmed", "source_worker_job_scope_invalid", "source_worker_module_not_installed", "source_worker_storage_scope_invalid", "source_worker_host_configuration_invalid", "source_worker_initial_or_retained_authority_unavailable", "source_worker_program_digest_invalid", "source_worker_git_resolution_invalid", "source_worker_runtime_open_unconfirmed", "source_worker_preparation_capture_unconfirmed", "source_worker_launch_flags_required", "source_worker_launch_identity_invalid", "source_worker_membership_unconfirmed", "source_worker_cleanup_unconfirmed"];
    console.error(error instanceof Error && known.includes(error.message) ? error.message : "source_worker_refused"); process.exit(1);
  }
}
