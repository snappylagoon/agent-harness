/** Disposable adapter proof inside real retained controller custody; not an installed job trigger. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withTimeout } from "@agent-harness/core/Async";
import { AiCallerSchema, AiCallerKind } from "@agent-harness/core";
import { selfEditProcessIdentity, runSelfEditOwnedProcess } from "@agent-harness/sessions/selfedit/Process";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { NativeManagedOwner } from "../../../scripts/selfedit/ManagedOwner";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { NativeSwapOwner } from "../../../scripts/selfedit/NativeSwapOwner";
import { ManagedDataFence } from "../../../scripts/selfedit/ManagedDataFence";
import { publishSwapFile } from "../../../scripts/selfedit/SwapFiles";
import { swapArtifactInvocation } from "../../../scripts/selfedit/Swap";
import { swapDigest } from "../../../scripts/selfedit/SwapFiles";
import { runDriverRuntimeWorker } from "../../../scripts/selfedit/DriverRuntime";
import { readSourceWorkerReference } from "../../../scripts/selfedit/SourceWorker";
import { bindDriverCanonicalRead } from "../../../scripts/selfedit/DriverRead";
import { createDriverReadEnvelope, DriverReadEnvelopeRefused } from "../../../scripts/selfedit/DriverReadEnvelope";
import { bindDriverStopped } from "../../../scripts/selfedit/DriverStopped";
import { runtimeWorkerEnvelopeSchema } from "../../../scripts/selfedit/RuntimeWorker";
import { sourceWorkerConfigSchema } from "../../../scripts/selfedit/SourceWorker";
import type { NativeSwapOwnerOptions } from "../../../scripts/selfedit/NativeSwapOwner";
import type { ManagedSourceOperation } from "../../../scripts/selfedit/ManagedDataFence";

const reader = Bun.stdin.stream().getReader(); let pending = "";
const frame = () => withTimeout(10, async () => {
  while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("fixture_stdin_ended"); pending += new TextDecoder().decode(chunk.value); }
  const end = pending.indexOf("\n"), line = pending.slice(0, end); pending = pending.slice(end + 1); return JSON.parse(line);
}, () => new Error("STALE: native swap fixture frame"));
const config = await frame();
const identity = selfEditProcessIdentity(), process = { pid: identity.processId, createdAt: identity.creationTime };
const native = new NativeManagedOwner({ binary: config.binary, pipeName: config.pipeName, privateWorkingDirectory: config.root,
  lease: config.lease, credential: async () => "synthetic-native-swap-token" });
console.log(`READY ${process.pid} ${process.createdAt} ${config.lease.sourceGeneration} ${config.lease.generation}`);
const bootstrap = await frame();
console.log(`BOOTSTRAPPED ${process.pid} ${process.createdAt} ${config.lease.sourceGeneration} ${config.lease.generation}`);
let stage = "bootstrap";
try {
  // The native handshake waiter, rather than a fabricated readiness fact, changes Starting to Bootstrapped.
  await withTimeout(5, async () => { for (;;) { try { await native.assert(AbortSignal.timeout(1000)); return; } catch { await Bun.sleep(10); } } }, () => new Error("STALE: native controller bootstrap"));
  const fence = await NativePromotionFence.attachManaged(native, config.common, config.root, { jobId: config.jobId, attempt: 1, deploymentId: config.plan.deploymentId }, AbortSignal.timeout(10000));
  const controller = { launchId: config.controllerId, process, generation: bootstrap.generation };
  const directory = join(config.root, "jobs", config.jobId, "source", "1"); mkdirSync(directory, { recursive: true });
  const operationId = randomUUID(), intent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: config.jobId, attempt: 1, sessionId: config.sessionId, owner: identity };
  publishSwapFile(join(directory, `${operationId}.intent.json`), JSON.stringify(intent));
  const receipt = await runSelfEditOwnedProcess({ owner: identity, jobId: config.jobId, attempt: 1, sessionId: intent.sessionId, operationId,
    executable: processExec(), arguments: ["--no-env-file", "-e", "process.exit(0)"], cwd: directory,
    environment: { SystemRoot: globalThis.process.env.SystemRoot! }, timeoutMs: 3000, receiptPath: join(directory, `${operationId}.json`), signal: AbortSignal.timeout(10000), receive: () => {} });
  if (receipt.activeProcesses !== 0 || receipt.exitCode !== 0) throw new Error("fixture_source_not_stopped");
  stage = "runtime_read";
  const configurationDirectory = join(directory, randomUUID()); mkdirSync(configurationDirectory);
  await trustedSecretFiles.restrictDirectory(configurationDirectory);
  const configuration = join(configurationDirectory, "config.json"), policy = join(configurationDirectory, "policy.json"), storageUrl = `libsql:${config.plan.database.path}`;
  publishSwapFile(policy, JSON.stringify({ protectedPaths: [], maxUsd: 0, autoApprove: { enabled: false } }));
  publishSwapFile(configuration, JSON.stringify({ version: 1, storageUrl, hostOptions: { tenant: "default", plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: storageUrl } }] },
    git: { program: config.binary, digest: swapDigest(config.binary) }, source: { repoName: "repo", builder: "builder", reviewer: "reviewer", artifactKind: "bun_script_bundle", artifactRelativePath: "manifest.json", permittedCredentialNames: ["SYNTHETIC"], credentialNames: {},
      sameUserExposureAccepted: true, syncedExposureAccepted: false, policy: { path: policy, digest: swapDigest(policy) } } }));
  const workingDirectory = join(config.root, "work"); mkdirSync(workingDirectory); await trustedSecretFiles.restrictDirectory(workingDirectory);
  const makeEnvelope = createDriverReadEnvelope({ configuration: { path: configuration, digest: swapDigest(configuration) }, tenant: "default", deploymentId: config.plan.deploymentId,
    workingDirectory, context: async signal => ({ custody: { helper: { program: config.binary, digest: swapDigest(config.binary) }, pipeName: config.pipeName, lease: native.receipt,
      roots: await native.roots(signal), directories: await native.registeredDirectories(signal), controller }, engine: { launchId: config.previous.launchId, ...config.previous.birth } }) });
  const envelopeRef = await makeEnvelope(config.jobId, AbortSignal.timeout(30000), { sessionId: config.sessionId, attempt: 1 });
  const envelope = envelopeRef.path, prepared = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(envelopeRef));
  writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage: "runtime_envelope" }));
  const output = prepared.outputPath, readDirectory = prepared.operation.directory;
  let manifestRefused = false;
  try { await runDriverRuntimeWorker({ manifest: { path: `${config.worker}.manifest.json`, digest: "0".repeat(64) },
    envelope: { path: envelope, digest: swapDigest(envelope) }, signal: AbortSignal.timeout(10000) }); }
  catch (error) {
    manifestRefused = error instanceof Error && error.message === "driver_runtime_manifest_unconfirmed";
    if (!manifestRefused) throw error;
  }
  if (!manifestRefused) throw new Error("fixture_runtime_unreviewed_manifest_accepted");
  if ([output, ...[".json", ".runtime.json"].map(suffix => prepared.operation.intent.path.replace(/\.intent\.json$/, suffix))].some(existsSync)) throw new Error("fixture_runtime_refusal_published_completion");
  const readCanonical = bindDriverCanonicalRead({ execution: { configuration: { path: configuration, digest: swapDigest(configuration) },
    runtimeWorker: { path: `${config.worker}.manifest.json`, digest: swapDigest(`${config.worker}.manifest.json`) } },
    scope: { tenant: "default", deploymentId: config.plan.deploymentId }, envelope: async jobId => {
      if (jobId !== config.jobId) throw new Error("fixture_runtime_job_changed"); return { path: envelope, digest: swapDigest(envelope) };
    } });
  const completed = await readCanonical(config.jobId, AbortSignal.timeout(45000), { sessionId: config.sessionId, attempt: 1 });
  if (swapDigest(completed.reference.path) !== completed.reference.digest || swapDigest(output) !== completed.completion.references.result.digest ||
    completed.job.jobId !== config.jobId || completed.job.phase !== (config.mode === "terminal_stop" ? "cancelled" : "requested")) throw new Error("fixture_runtime_completion_changed");
  if (config.mode === "terminal_stop") {
    stage = "terminal_stop"; writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage }));
    const request = { jobId: config.jobId, attempt: 1, deploymentId: config.plan.deploymentId, leaseGeneration: fence.receipt.generation,
      requestId: "terminal-stop", deadline: Math.min(Date.parse(completed.job.deadline), Date.now() + 30000), artifactDigest: config.plan.candidate.digest, credentialRef: "fixture-secret" };
    const cleanupRequest = () => ({ ...request, deadline: Math.min(Date.parse(completed.job.deadline), Date.now() + 30000) });
    const source = { directory, intent, controller }, data = new ManagedDataFence(native, fence, controller, source);
    const stopped = bindDriverStopped({ context: async () => ({ native, fence, source,
      sourceIntent: { path: join(directory, `${operationId}.intent.json`), digest: swapDigest(join(directory, `${operationId}.intent.json`)) }, request: cleanupRequest() }) });
    const proof = await stopped(completed, AbortSignal.timeout(45000));
    if (swapDigest(proof.evidence.path) !== proof.evidence.digest || proof.fence.revision !== completed.job.revision || proof.runtime.digest !== completed.reference.digest) throw new Error("fixture_terminal_stop_fact_invalid");
    writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage: "terminal_stop_proof" }));
    const extra = Bun.spawn([config.extra], { env: {}, stdout: "ignore", stderr: "ignore" });
    let extraRefused = false;
    try {
      if (Date.parse(completed.job.deadline) - Date.now() < 30000) throw new Error("fixture_stop_negative_deadline_insufficient");
      try { await data.assert(cleanupRequest()); } catch (error) { extraRefused = error instanceof Error && error.message === "managed_data_consumers_unconfirmed"; }
      if (!extraRefused) throw new Error("fixture_terminal_wrong_extra_refusal");
      let bindingRefused = false; try { await stopped(completed, AbortSignal.timeout(45000)); } catch { bindingRefused = true; }
      if (!bindingRefused) throw new Error("fixture_terminal_extra_binding_accepted");
    }
    finally { extra.kill(); await extra.exited; }
    if (!extraRefused) throw new Error("fixture_terminal_extra_consumer_accepted");
    writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage: "terminal_extra_refused" }));
    const missingId = randomUUID(), missing = { ...intent, operationId: missingId, jobName: `Local\\selfedit-${missingId}` };
    publishSwapFile(join(directory, `${missingId}.intent.json`), JSON.stringify(missing));
    let missingRefused = false;
    if (Date.parse(completed.job.deadline) - Date.now() < 30000) throw new Error("fixture_stop_negative_deadline_insufficient");
    try { await data.assert(cleanupRequest()); } catch (error) { missingRefused = error instanceof Error && error.message === "managed_data_prior_source_stop_unconfirmed"; }
    let bindingRefused = false; try { await stopped(completed, AbortSignal.timeout(45000)); } catch { bindingRefused = true; }
    if (!bindingRefused) throw new Error("fixture_terminal_missing_binding_accepted");
    if (!missingRefused) throw new Error("fixture_terminal_missing_completion_accepted");
    writeFileSync(config.output, JSON.stringify({ terminalStopped: true, extraRefused, missingRefused, sourceActiveProcesses: receipt.activeProcesses }));
  } else {
  z.object({ terminalUsage: z.strictObject({ state: z.literal("unavailable"), reason: z.literal("descendant_unsettled") }) })
    .parse(await readSourceWorkerReference(completed.completion.references.result, 1024 * 1024));
  // Real worker refusal before storage, without a TS substitute for a native desktop ACK.
  stage = "api_fixture_metadata"; writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage }));
  const badId = randomUUID(), badDirectory = join(directory, badId); mkdirSync(badDirectory); await trustedSecretFiles.restrictDirectory(badDirectory);
  const badIntent = { ...intent, operationId: badId, jobName: `Local\\selfedit-${badId}` }, badIntentPath = join(badDirectory, `${badId}.intent.json`);
  publishSwapFile(badIntentPath, JSON.stringify(badIntent));
  const witness = join(config.root, "data", `${badId}-must-not-open.db`), witnessUrl = `libsql:${witness}`;
  const badConfig = sourceWorkerConfigSchema.parse(await readSourceWorkerReference({ path: configuration, digest: swapDigest(configuration) }));
  badConfig.storageUrl = witnessUrl; badConfig.hostOptions = { tenant: "default", plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: witnessUrl } }] };
  const badConfigPath = join(badDirectory, "config.json"), badJournal = join(badDirectory, "journal.json"), badEnvelope = join(badDirectory, "envelope.json"), badOutput = join(badDirectory, "result.json");
  publishSwapFile(badConfigPath, JSON.stringify(badConfig)); publishSwapFile(badJournal, "");
  const readEnvelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference({ path: envelope, digest: swapDigest(envelope) }));
  const fixtureOffer = { version: 1, clientTier: "api_fixture", owner: readEnvelope.custody.lease.owner, sourceGeneration: readEnvelope.custody.lease.sourceGeneration,
    leaseGeneration: readEnvelope.custody.lease.generation, connectionRef: config.previous.connectionRef, generation: config.previous.birth.generation, process: config.previous.birth.process,
    artifactDigest: config.plan.previous.digest, buildId: config.plan.previous.buildId,
    context: { kind: "job", jobId: config.jobId, attempt: 1, supervisorReceiptId: "fixture-no-ack", sessionId: config.sessionId, cursor: 0, turnIds: [], approvalIds: [] } };
  const rejected = { ...readEnvelope, kind: "commit_runtime", config: { path: badConfigPath, digest: swapDigest(badConfigPath) },
    operation: { directory: badDirectory, intent: { path: badIntentPath, digest: swapDigest(badIntentPath) } }, outputPath: badOutput,
    journal: { path: badJournal, digest: swapDigest(badJournal) }, offer: fixtureOffer };
  if (!runtimeWorkerEnvelopeSchema.safeParse({ ...rejected, offer: { ...fixtureOffer, clientTier: "desktop" } }).success || runtimeWorkerEnvelopeSchema.safeParse(rejected).success) throw new Error("fixture_catch_up_tier_control_invalid");
  publishSwapFile(badEnvelope, JSON.stringify(rejected));
  stage = "api_fixture_child"; writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage }));
  const badReceipt = await runSelfEditOwnedProcess({ owner: identity, jobId: config.jobId, attempt: 1, sessionId: config.sessionId, operationId: badId,
    executable: processExec(), arguments: ["--no-install", "--no-env-file", config.worker, "--envelope", badEnvelope, "--digest", swapDigest(badEnvelope)], cwd: badDirectory,
    environment: { SystemRoot: globalThis.process.env.SystemRoot! }, timeoutMs: 10000, receiptPath: join(badDirectory, `${badId}.json`), signal: AbortSignal.timeout(20000), receive: () => {} });
  if (badReceipt.exitCode !== 1 || badReceipt.activeProcesses !== 0 || badReceipt.timedOut || existsSync(badOutput) || existsSync(witness)) throw new Error("fixture_api_tier_reached_storage");
  stage = "native_swap"; writeFileSync(join(config.root, "fixture-progress.json"), JSON.stringify({ stage }));
  const source: ManagedSourceOperation = { directory, intent, controller };
  const plan = { ...config.plan, leaseGeneration: fence.receipt.generation };
  const options: NativeSwapOwnerOptions = { native, fence, plan, caller: AiCallerSchema.parse({ id: "fixture" }), controller, source,
    previous: config.previous, credentialRef: "fixture-secret", workingDirectory: config.root };
  let owner = await NativeSwapOwner.open(options, AbortSignal.timeout(10000));
  for (const kind of [undefined, AiCallerKind.Service]) {
    let refused = false;
    try { await NativeSwapOwner.open({ ...options, caller: { ...options.caller, kind } as never }, AbortSignal.timeout(5000)); } catch { refused = true; }
    if (!refused) throw new Error("fixture_caller_kind_replay_accepted");
  }
  const endpoint = await owner.endpoint("fixture-secret", "previous", AbortSignal.timeout(5000));
  const response = await fetch(new URL("/healthz", endpoint.url), { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("fixture_private_health_refused"); await response.arrayBuffer();
  const retiring = await native.control(config.previous.launchId, { request_id: "retiring-worker", receipt_id: config.previous.connectionRef,
    generation: config.previous.birth.generation, deadline: Date.now() + 5000, kind: "observe" }, AbortSignal.timeout(5000));
  if (!retiring.ok || retiring.kind !== "observe") throw new Error("fixture_retiring_worker_unknown");
  const freeze = await owner.freeze("fixture-secret", "freeze", AbortSignal.timeout(35000));
  if (JSON.stringify(await owner.frozen("freeze", AbortSignal.timeout(3000))) !== JSON.stringify(freeze)) throw new Error("fixture_freeze_not_durable");
  owner = await NativeSwapOwner.open(options, AbortSignal.timeout(5000));
  if (await owner.stop("previous", { ...config.previous.birth.process, createdAt: "1" }, AbortSignal.timeout(1000)) !== "unknown") throw new Error("fixture_wrong_birth_accepted");
  if (await owner.stop("previous", config.previous.birth.process, AbortSignal.timeout(10000)) !== "stopped") throw new Error("fixture_old_stop_unconfirmed");
  const request = { ...plan, requestId: "request", deadline: Date.now() + 30000, artifactDigest: plan.candidate.digest, credentialRef: "fixture-secret" };
  stage = "initial_data_fence"; await owner.assertDataFence(request);
  const extra = Bun.spawn([config.extra], { env: {}, stdout: "ignore", stderr: "ignore" });
  let extraRefused = false;
  try { await owner.assertDataFence(request); } catch { extraRefused = true; }
  finally { extra.kill(); await extra.exited; }
  if (!extraRefused) throw new Error("fixture_extra_consumer_accepted");
  stage = "after_extra_exit"; await owner.assertDataFence(request);
  stage = "candidate_launch"; const invocation = swapArtifactInvocation(plan.candidate, config.activated);
  const candidate = await owner.launch("candidate", "candidate-launch", invocation.program, invocation.args, AbortSignal.timeout(15000));
  if (candidate.kind !== "running" || candidate.admission !== "probation" || candidate.acceptedUserWrites) throw new Error("fixture_candidate_admission_invalid");
  const launchIntent = JSON.parse(readFileSync(join(plan.root, "native-owner", "candidate_launch.intent.json"), "utf8")).value;
  if (launchIntent.previousWorker !== retiring.data.worker_id) throw new Error("fixture_retiring_worker_changed");
  const candidateRef = await owner.connection("candidate", AbortSignal.timeout(2000));
  if (candidateRef?.connectionRef === config.previous.connectionRef || candidateRef?.birth.generation === config.previous.birth.generation) throw new Error("fixture_candidate_identity_reused");
  if (await owner.stop("candidate", candidate.process, AbortSignal.timeout(10000)) !== "stopped") throw new Error("fixture_candidate_stop_unconfirmed");
  owner = await NativeSwapOwner.open(options, AbortSignal.timeout(5000));
  const observed = await owner.observe("candidate", AbortSignal.timeout(3000));
  if (observed.kind !== "stopped" || observed.acceptedUserWrites) throw new Error("fixture_reopened_stop_unconfirmed");
  const rollbackInvocation = swapArtifactInvocation(plan.previous);
  const rollback = await owner.launch("previous", "rollback-launch", rollbackInvocation.program, rollbackInvocation.args, AbortSignal.timeout(15000));
  if (rollback.kind !== "running" || rollback.admission !== "probation" || rollback.acceptedUserWrites || rollback.process.createdAt === config.previous.birth.process.createdAt) throw new Error("fixture_rollback_admission_invalid");
  const rollbackIntent = JSON.parse(readFileSync(join(plan.root, "native-owner", "previous_launch.intent.json"), "utf8")).value;
  if (rollbackIntent.previousWorker !== retiring.data.worker_id) throw new Error("fixture_rollback_worker_changed");
  if (await owner.stop("previous", rollback.process, AbortSignal.timeout(10000)) !== "stopped") throw new Error("fixture_rollback_stop_unconfirmed");
  const missingId = randomUUID(), missing = { ...intent, operationId: missingId, jobName: `Local\\selfedit-${missingId}` };
  publishSwapFile(join(directory, `${missingId}.intent.json`), JSON.stringify(missing));
  let missingRefused = false;
  try { await owner.assertDataFence(request); } catch { missingRefused = true; }
  if (!missingRefused) throw new Error("fixture_missing_completion_accepted");
  writeFileSync(config.output, JSON.stringify({ privateHealth: true, witness: freeze.witness, oldStopped: true, extraRefused, missingRefused, candidateStopped: true, probation: true, rehydrated: true, callerRefused: true, runtimeRead: true, retiringWorker: true, rollbackWorker: true, sourceActiveProcesses: receipt.activeProcesses }));
  }
} catch (error) {
  const members = Bun.spawnSync([config.members, `Local\\self-edit-engine-controller-${config.lease.owner.pid}-${config.lease.owner.createdAt}-${bootstrap.generation}`], { env: {}, timeout: 5000, windowsHide: true });
  writeFileSync(config.output, JSON.stringify({ error: error instanceof Error ? error.message : "fixture_failed", stage,
    detail: error instanceof DriverReadEnvelopeRefused ? error.stage : undefined, members: members.stdout.toString() })); globalThis.process.exitCode = 1;
} finally { await reader.cancel(); reader.releaseLock(); }
function processExec() { return globalThis.process.execPath; }
