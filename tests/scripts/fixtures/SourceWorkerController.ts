/** Bounded disposable DB-free custody fixture. It never grants permissions or constructs agents. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withTimeout } from "@agent-harness/core/Async";
import { noLinks, trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { NativeManagedOwner } from "../../../scripts/selfedit/ManagedOwner";
import { publishSwapFile, swapDigest } from "../../../scripts/selfedit/SwapFiles";
import { runDriverSourceWorker, DriverSourceOutcome } from "../../../scripts/selfedit/DriverSource";
const config = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const sourceTimeoutMs = config.sourceTimeoutMs ?? 120000;
if (!Number.isSafeInteger(sourceTimeoutMs) || sourceTimeoutMs < 1 || sourceTimeoutMs > 180000) throw new Error("fixture_source_timeout_invalid");
const identity = selfEditProcessIdentity(), reader = Bun.stdin.stream().getReader(); let pending = "";
const line = () => withTimeout(15, async () => {
  while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("fixture_registration_ended"); pending += new TextDecoder().decode(chunk.value); if (pending.length > 65536) throw new Error("fixture_registration_bound"); }
  const at = pending.indexOf("\n"), value = pending.slice(0, at); pending = pending.slice(at + 1); return value;
}, () => new Error("STALE: fixture registration"));
try {
  if (await line() !== "fixture-prepared") throw new Error("fixture_registration_refused");
  console.log(`READY ${identity.processId} ${identity.creationTime} ${config.lease.sourceGeneration} ${config.lease.generation}`);
  const registration = JSON.parse(await line());
  const owner = new NativeManagedOwner({ binary: config.helper, pipeName: config.pipe, privateWorkingDirectory: config.root, lease: config.lease, credential: async () => { throw new Error("fixture_no_engine_credentials"); } });
  console.log(`BOOTSTRAPPED ${identity.processId} ${identity.creationTime} ${config.lease.sourceGeneration} ${config.lease.generation}`);
  for (let index = 0; index < (config.steps ?? 4); index++) {
    const request = join(config.root, `fixture-step-${index}.json`);
    await withTimeout(180, async () => { while (!existsSync(request)) await Bun.sleep(25); }, () => new Error(`STALE: fixture step ${index}`));
    noLinks(request); const step = JSON.parse(readFileSync(request, "utf8"));
    const operationId = randomUUID(), directory = join(config.root, "jobs", step.jobId, "source", String(step.attempt), operationId); mkdirSync(directory, { recursive: true }); await trustedSecretFiles.restrictDirectory(directory);
    const intent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId: step.jobId, attempt: step.attempt, sessionId: step.sessionId, owner: identity };
    const intentPath = join(directory, `${operationId}.intent.json`); publishSwapFile(intentPath, JSON.stringify(intent));
    const configuration = join(directory, "config.json"); publishSwapFile(configuration, readFileSync(config.sourceConfig));
    const directories = await owner.registeredDirectories(AbortSignal.timeout(10000));
    const envelope = { version: 1, kind: "source_job", jobId: step.jobId, startAttempt: step.attempt, tenant: "default", deploymentId: directories.deploymentId, config: { path: configuration, digest: swapDigest(configuration) }, launch: { manifest: { path: config.worker + ".manifest.json", digest: swapDigest(config.worker + ".manifest.json") } },
      custody: { helper: { program: config.helper, digest: swapDigest(config.helper) }, pipeName: config.pipe, lease: await owner.currentLease(AbortSignal.timeout(10000)), roots: await owner.roots(AbortSignal.timeout(10000)), directories, controller: registration.controller },
      operation: { directory, intent: { path: intentPath, digest: swapDigest(intentPath) } }, mode: step.mode, outputPath: join(directory, "result.json") };
    const envelopePath = join(directory, "envelope.json"); publishSwapFile(envelopePath, JSON.stringify(envelope));
    const launch = { execution: { configuration: { path: config.sourceConfig, digest: swapDigest(config.sourceConfig) }, sourceWorker: { ...envelope.launch.manifest } },
      envelope: { path: envelopePath, digest: swapDigest(envelopePath) }, deadline: step.deadline,
      signal: AbortSignal.timeout(sourceTimeoutMs + 5000) };
    const pendingSource = runDriverSourceWorker(launch);
    // Mutating the caller's object after dispatch must not replace its captured runtime, deadline or cancellation signal.
    launch.deadline = 0; launch.signal = AbortSignal.abort(); launch.execution.sourceWorker.path = "caller-mutated-manifest";
    const completed = await pendingSource;
    const result = completed.completion.outcome === DriverSourceOutcome.Returned ? completed.completion.result : null;
    publishSwapFile(join(config.root, `fixture-done-${index}.json`), JSON.stringify({ receipt: completed.completion.receipt, diagnostic: completed.completion.outcome,
      completion: completed.reference, directory, intent: { path: intentPath, digest: swapDigest(intentPath) }, controller: registration.controller, result }));
  }
  await withTimeout(30, async () => { while (!existsSync(join(config.root, "fixture-finish"))) await Bun.sleep(25); }, () => new Error("STALE: fixture finish"));
} catch (error) {
  const message = error instanceof Error ? error.message : "unknown";
  writeFileSync(join(config.root, "fixture-refusal.json"), JSON.stringify({ code: /^[A-Za-z_ :0-9-]{1,160}$/.test(message) ? message : "fixture_source_controller_refused", errno: (error as NodeJS.ErrnoException).code, syscall: (error as NodeJS.ErrnoException).syscall }), { flag: "wx", mode: 0o600 });
  console.error("fixture_source_controller_refused"); process.exit(1);
}
finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
process.exit(0);
