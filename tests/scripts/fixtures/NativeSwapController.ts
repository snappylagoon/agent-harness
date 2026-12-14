/** Disposable adapter proof inside real retained controller custody; not an installed job trigger. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withTimeout } from "@agent-harness/core/Async";
import { AiCallerSchema, AiCallerKind } from "@agent-harness/core";
import { selfEditProcessIdentity, runSelfEditOwnedProcess } from "@agent-harness/sessions/selfedit/Process";
import { NativeManagedOwner } from "../../../scripts/selfedit/ManagedOwner";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { NativeSwapOwner } from "../../../scripts/selfedit/NativeSwapOwner";
import { ManagedDataFence } from "../../../scripts/selfedit/ManagedDataFence";
import { publishSwapFile } from "../../../scripts/selfedit/SwapFiles";
import { swapArtifactInvocation } from "../../../scripts/selfedit/Swap";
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
  const fence = await NativePromotionFence.attachManaged(native, config.common, config.root, { jobId: "job", attempt: 1, deploymentId: "fixture" }, AbortSignal.timeout(10000));
  const controller = { launchId: config.controllerId, process, generation: bootstrap.generation };
  const directory = join(config.root, "jobs", "job", "source", "1"); mkdirSync(directory, { recursive: true });
  const operationId = randomUUID(), intent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: "job", attempt: 1, sessionId: "fixture-session", owner: identity };
  publishSwapFile(join(directory, `${operationId}.intent.json`), JSON.stringify(intent));
  const receipt = await runSelfEditOwnedProcess({ owner: identity, jobId: "job", attempt: 1, sessionId: intent.sessionId, operationId,
    executable: processExec(), arguments: ["--no-env-file", "-e", "process.exit(0)"], cwd: directory,
    environment: { SystemRoot: globalThis.process.env.SystemRoot! }, timeoutMs: 3000, receiptPath: join(directory, `${operationId}.json`), signal: AbortSignal.timeout(10000), receive: () => {} });
  if (receipt.activeProcesses !== 0 || receipt.exitCode !== 0) throw new Error("fixture_source_not_stopped");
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
  const candidateRef = await owner.connection("candidate", AbortSignal.timeout(2000));
  if (candidateRef?.connectionRef === config.previous.connectionRef || candidateRef?.birth.generation === config.previous.birth.generation) throw new Error("fixture_candidate_identity_reused");
  if (await owner.stop("candidate", candidate.process, AbortSignal.timeout(10000)) !== "stopped") throw new Error("fixture_candidate_stop_unconfirmed");
  owner = await NativeSwapOwner.open(options, AbortSignal.timeout(5000));
  const observed = await owner.observe("candidate", AbortSignal.timeout(3000));
  if (observed.kind !== "stopped" || observed.acceptedUserWrites) throw new Error("fixture_reopened_stop_unconfirmed");
  const missingId = randomUUID(), missing = { ...intent, operationId: missingId, jobName: `Local\\selfedit-${missingId}` };
  publishSwapFile(join(directory, `${missingId}.intent.json`), JSON.stringify(missing));
  let missingRefused = false;
  try { await owner.assertDataFence(request); } catch { missingRefused = true; }
  if (!missingRefused) throw new Error("fixture_missing_completion_accepted");
  writeFileSync(config.output, JSON.stringify({ privateHealth: true, witness: freeze.witness, oldStopped: true, extraRefused, missingRefused, candidateStopped: true, probation: true, rehydrated: true, callerRefused: true, sourceActiveProcesses: receipt.activeProcesses }));
} catch (error) {
  const members = Bun.spawnSync([config.members, `Local\\self-edit-engine-controller-${config.lease.owner.pid}-${config.lease.owner.createdAt}-${bootstrap.generation}`], { env: {}, timeout: 5000, windowsHide: true });
  writeFileSync(config.output, JSON.stringify({ error: error instanceof Error ? error.message : "fixture_failed", stage, members: members.stdout.toString() })); globalThis.process.exitCode = 1;
} finally { await reader.cancel(); reader.releaseLock(); }
function processExec() { return globalThis.process.execPath; }
