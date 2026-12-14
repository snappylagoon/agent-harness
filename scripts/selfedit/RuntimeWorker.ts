/** Short owned DB process. The surviving controller never borrows its storage connection. */
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { openStorage, databaseOf, PACKAGES } from "@agent-harness/storage";
import { bundledOptions } from "@agent-harness/api/Modules";
import { SelfEditParentPolicyState, selfEditCallerOf, selfEditJobSchema, isDecimalUsd } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { readSelfEditTerminalUsage, SelfEditUsageState, SelfEditUsageUnavailable, SelfEditUsageScope } from "@agent-harness/sessions/selfedit/Usage";
import type { SelfEditTerminalUsageResult } from "@agent-harness/sessions/selfedit/Usage";
import { sourceWorkerCustodySchema, sourceWorkerFileReferenceSchema, sourceWorkerOperationSchema, sourceWorkerProcessSchema,
  sourceWorkerConfigSchema, sourceWorkerHostOptions, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath, verifySourceWorkerCustody } from "./SourceWorker";
import { SELF_EDIT_CONFIGURATION_DIGEST_METADATA } from "./Source";
import { commitSelfEditSupervisorResult } from "./Reconcile";
import type { SelfEditRuntimeAcceptance } from "./Reconcile";
import { SupervisorJournal } from "./SupervisorJournal";
import { publishSwapFile, swapDigest } from "./SwapFiles";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), positive = z.number().int().positive().safe();
const engineSchema = z.strictObject({ launchId: z.string().min(1).max(128), generation: positive, process: sourceWorkerProcessSchema });
const base = z.strictObject({ version: z.literal(1), jobId: id, tenant: z.string().min(1).max(128), deploymentId: z.string().min(1).max(128),
  config: sourceWorkerFileReferenceSchema, custody: sourceWorkerCustodySchema, operation: sourceWorkerOperationSchema,
  engine: engineSchema, outputPath: z.string().min(1).max(2048) });
const offerSchema = z.unknown().transform((input, ctx) => {
  try {
    const offer = managedDesktopOffer(input as ManagedDesktopOffer);
    if (offer.clientTier !== "desktop" || offer.context.kind !== "job") throw new Error();
    return { ...offer, clientTier: "desktop" as const, context: offer.context };
  }
  catch { ctx.addIssue({ code: "custom", message: "runtime_worker_offer_invalid" }); return z.NEVER; }
});
export const runtimeWorkerEnvelopeSchema = z.discriminatedUnion("kind", [
  base.extend({ kind: z.literal("read_job") }).strict(),
  base.extend({ kind: z.literal("commit_runtime"), journal: sourceWorkerFileReferenceSchema, offer: offerSchema }).strict(),
]).refine(value => value.deploymentId === value.custody.directories.deploymentId);
export type RuntimeWorkerEnvelope = z.infer<typeof runtimeWorkerEnvelopeSchema>;
export type RuntimeWorkerResult = { version: 1; kind: "job_read" | "runtime_committed"; job: SelfEditJob;
  terminalUsage: SelfEditTerminalUsageResult; process: { pid: number; createdAt: string } };
const count = z.number().int().nonnegative().safe(), money = z.string().refine(isDecimalUsd);
const terminalUsageSchema: z.ZodType<SelfEditTerminalUsageResult> = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal(SelfEditUsageState.Unavailable), reason: z.enum(SelfEditUsageUnavailable) }),
  z.strictObject({ state: z.literal(SelfEditUsageState.Priced), scope: z.literal(SelfEditUsageScope.Terminal), costUsd: money,
    totals: z.strictObject({ messages: count, inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count, costUsd: money, unpricedMessages: z.literal(0) }),
    turnIds: z.array(id).min(1).max(16384), turnSequences: z.array(z.strictObject({ turnId: id, seq: count })).min(1).max(16384) })
    .refine(value => value.costUsd === value.totals.costUsd && value.turnIds.length === value.turnSequences.length &&
      value.turnIds.every((turnId, index) => turnId === value.turnSequences[index]!.turnId && (index === 0 || value.turnIds[index - 1]! < turnId))),
]);
export { terminalUsageSchema as runtimeTerminalUsageSchema };
/** Structure only: actual canonical/ledger provenance comes from this measured worker and its native receipt. */
export const runtimeWorkerResultSchema: z.ZodType<RuntimeWorkerResult> = z.strictObject({ version: z.literal(1), kind: z.enum(["job_read", "runtime_committed"]),
  job: selfEditJobSchema, terminalUsage: terminalUsageSchema, process: sourceWorkerProcessSchema });

export async function runRuntimeWorker(reference: { path: string; digest: string }): Promise<void> {
  if (!process.execArgv.includes("--no-install") || !process.execArgv.includes("--no-env-file")) throw new Error("runtime_worker_launch_flags_required");
  reference = sourceWorkerFileReferenceSchema.parse(reference);
  const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(reference));
  const root = join(envelope.custody.roots.deploymentRoot, "jobs", envelope.jobId);
  // Runtime readers are retained in the same recorded Source history so final data-fence scans cannot omit them.
  const operationRoot = join(root, "source");
  for (const path of [reference.path, envelope.config.path, envelope.operation.directory, envelope.operation.intent.path, envelope.outputPath]) sourceWorkerOwnedPath(operationRoot, path);
  if (existsSync(envelope.outputPath)) throw new Error("runtime_worker_output_already_exists");
  const config = sourceWorkerConfigSchema.parse(await readSourceWorkerReference(envelope.config));
  const options = sourceWorkerHostOptions(config, envelope), modules = bundledOptions().modules;
  const driver = PACKAGES[databaseOf(config.storageUrl)];
  if (!driver || !Object.hasOwn(modules, driver)) throw new Error("runtime_worker_storage_not_installed");
  const systemRoot = process.env["SystemRoot"];
  if (process.platform !== "win32" || !systemRoot) throw new Error("runtime_worker_windows_required");
  for (const name of Object.keys(process.env)) delete process.env[name];
  process.env["SystemRoot"] = systemRoot;
  const signal = AbortSignal.timeout(30000);
  const native = await verifySourceWorkerCustody({ custody: envelope.custody, workingDirectory: root, signal });
  const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
  if (intent.jobId !== envelope.jobId || intent.owner.processId !== envelope.custody.controller.process.pid || intent.owner.creationTime !== envelope.custody.controller.process.createdAt) throw new Error("runtime_worker_operation_invalid");
  // The verifier above checks the reference. This fixed native command separately proves actual caller job membership.
  await native.driverEndpoint(envelope.engine.launchId, envelope.engine, signal);
  for (const [path, digest] of [[reference.path, reference.digest], [envelope.config.path, envelope.config.digest], [envelope.operation.intent.path, envelope.operation.intent.digest]] as const) {
    await native.pin(path, signal); if (swapDigest(path) !== digest) throw new Error("runtime_worker_reference_changed");
  }
  let journal: SupervisorJournal | undefined;
  if (envelope.kind === "commit_runtime") {
    sourceWorkerOwnedPath(root, envelope.journal.path);
    if (statSync(envelope.journal.path).size > 8 * 1024 * 1024) throw new Error("runtime_worker_journal_bound");
    await native.pin(envelope.journal.path, signal);
    const assertJournal = () => {
      native.assertLeaseSync(envelope.custody.lease);
      if (swapDigest(envelope.journal.path) !== envelope.journal.digest) throw new Error("runtime_worker_journal_changed");
    };
    assertJournal(); journal = new SupervisorJournal(envelope.journal.path, assertJournal);
  }
  native.assertLeaseSync(envelope.custody.lease);
  // Use only the captured installed driver. No createHost, migrations, dynamic install or background loop runs here.
  const storage = await openStorage(config.storageUrl, { modules: options.modules });
  let job: SelfEditJob, terminalUsage: SelfEditTerminalUsageResult;
  try {
    {
      await using unit = await storage.unitOfWork();
      const current = await unit.selfEditJobs.get(envelope.tenant, envelope.jobId);
      if (!current || current.tenant !== envelope.tenant || current.target.deploymentId !== envelope.deploymentId ||
        (envelope.kind === "commit_runtime" ? intent.attempt !== current.attempt : intent.attempt > current.attempt) || intent.sessionId !== current.sessionId) throw new Error("runtime_worker_job_scope_invalid");
      selfEditCallerOf(current);
      if (envelope.kind === "commit_runtime") {
        if (current.parentPolicy.state !== SelfEditParentPolicyState.Captured) throw new Error("runtime_worker_policy_unavailable");
        const parent = await unit.turns.get(current.parentPolicy.parentTurnId);
        if (!parent || parent.sessionId !== current.sessionId || parent.metadata[SELF_EDIT_CONFIGURATION_DIGEST_METADATA] !== envelope.config.digest) throw new Error("runtime_worker_original_configuration_changed");
      }
      job = current; await unit.commit();
    }
    if (envelope.kind === "commit_runtime") {
      const offer = envelope.offer;
      if (offer.clientTier !== "desktop" || offer.context.kind !== "job" || offer.context.jobId !== envelope.jobId || offer.context.attempt !== intent.attempt ||
        offer.sourceGeneration !== envelope.custody.lease.sourceGeneration || offer.leaseGeneration !== envelope.custody.lease.generation || !isDeepStrictEqual(offer.owner, envelope.custody.lease.owner) ||
        offer.generation !== envelope.engine.generation || !isDeepStrictEqual(offer.process, envelope.engine.process)) throw new Error("runtime_worker_acceptance_scope_invalid");
      const acceptance: SelfEditRuntimeAcceptance = { supervisorReceiptId: offer.context.supervisorReceiptId, connectionRef: offer.connectionRef, generation: offer.generation,
        sessionId: offer.context.sessionId, cursor: offer.context.cursor, process: offer.process };
      const assertAcceptance = async (input: SelfEditRuntimeAcceptance) => {
        if (!isDeepStrictEqual(input, acceptance)) throw new Error("runtime_worker_acceptance_changed");
        native.assertLeaseSync(envelope.custody.lease);
        if (swapDigest(envelope.journal.path) !== envelope.journal.digest) throw new Error("runtime_worker_journal_changed");
        const birth = await native.queryLaunch(envelope.engine.launchId, signal);
        if (birth.generation !== offer.generation || !isDeepStrictEqual(birth.process, offer.process)) throw new Error("runtime_worker_engine_changed");
        const state = await native.control(envelope.engine.launchId, { request_id: randomUUID(), receipt_id: offer.connectionRef, generation: offer.generation,
          deadline: Date.now() + 5000, kind: "observe" }, signal);
        if (!state.ok || state.kind !== "observe" || state.data.phase !== "probation" || state.data.accepted_user_writes || state.data.verification !== "acknowledged" || state.data.build_id !== offer.buildId) throw new Error("runtime_worker_admission_unconfirmed");
        // Saved engine/app proofs are queried only. A DB-backed probe while the catch-up unit owns its transaction would deadlock.
        if (!isDeepStrictEqual(await native.assertDesktopAck(offer, signal), offer)) throw new Error("runtime_worker_desktop_ack_unconfirmed");
        native.assertLeaseSync(envelope.custody.lease);
      };
      job = await commitSelfEditSupervisorResult({ tenant: envelope.tenant, jobId: envelope.jobId, journal: journal!, unitOfWork: () => storage.unitOfWork(), acceptance, assertAcceptance });
    }
    {
      await using unit = await storage.unitOfWork();
      // This is ledger metadata only. Unavailable cost never substitutes for native stop,
      // nor prevents the existing storage-close barrier and canonical result from returning.
      terminalUsage = await readSelfEditTerminalUsage(unit, job); await unit.commit();
    }
  } finally { await storage.close(); }
  native.assertLeaseSync(envelope.custody.lease);
  const actual = selfEditProcessIdentity();
  const result = runtimeWorkerResultSchema.parse({ version: 1, kind: envelope.kind === "read_job" ? "job_read" : "runtime_committed", job,
    terminalUsage, process: { pid: actual.processId, createdAt: actual.creationTime } });
  if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024 && result.terminalUsage.state === SelfEditUsageState.Priced) {
    result.terminalUsage = { state: SelfEditUsageState.Unavailable, reason: SelfEditUsageUnavailable.Bounds };
  }
  if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) throw new Error("runtime_worker_result_bound");
  publishSwapFile(envelope.outputPath, JSON.stringify(result));
}
if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== "--envelope" || args[2] !== "--digest") throw new Error("runtime_worker_arguments_invalid");
    await runRuntimeWorker({ path: args[1]!, digest: args[3]! }); process.exit(0);
  } catch { process.stderr.write("runtime_worker_refused\n"); process.exit(1); }
}
