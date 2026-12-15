import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withTimeout } from "@agent-harness/core/Async";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { publishSwapFile, swapDigest } from "../../scripts/selfedit/SwapFiles";

test("actual worker membership and pinned launch precede every captured storage open", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "swpre-")), deployment = join(root, "deployment"), source = join(root, "source"), helper = join(root, "owner.exe");
  mkdirSync(deployment); mkdirSync(source); mkdirSync(join(deployment, "data")); await trustedSecretFiles.restrictDirectory(root); await trustedSecretFiles.restrictDirectory(deployment); await trustedSecretFiles.restrictDirectory(source);
  const database = join(deployment, "data", "engine.db"), worker = join(root, "worker.js"), jobId = "preflight", sessionId = "no-session", jobRoot = join(deployment, "jobs", jobId);
  mkdirSync(jobRoot, { recursive: true }); await trustedSecretFiles.restrictDirectory(jobRoot);
  let nativeProcess: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined, owner: NativeManagedOwner | undefined, reader: { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock(): void } | undefined;
  try {
    console.log("[worker-preflight] build exact native owner and relocated worker/controller closures");
    const compiled = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", helper], { timeout: 30000, windowsHide: true }); expect(compiled.exitCode).toBe(0);
    for (const [entry, output] of [["scripts/selfedit/SourceWorker.ts", worker], ["tests/scripts/fixtures/SourceWorkerController.ts", join(root, "controller.js")]]) {
      const build = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", entry!, output!, "--script", "--minify"], { timeout: 30000, windowsHide: true }); expect(build.exitCode).toBe(0);
    }
    const policy = join(jobRoot, "policy.json"), configuration = join(root, "configuration.json"), git = Bun.which("git")!;
    writeFileSync(policy, JSON.stringify({ protected_paths: [], max_usd: 0, auto_approve: { enabled: false, max_files: 0, max_insertions: 0, allowed_paths: [] } }));
    const storageUrl = `libsql:${database}`;
    writeFileSync(configuration, JSON.stringify({ version: 1, storageUrl, hostOptions: { tenant: "default", projects: join(root, "projects"), secrets: { providers: ["env"], env: {} }, agent: { model: "fake:scripted" }, plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" }, { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: storageUrl } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" }, { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["synthetic"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" }, { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] }, git: { program: git, digest: swapDigest(git) }, source: { repoName: "repo", builder: "builder", reviewer: "reviewer", artifactKind: "file", artifactRelativePath: "artifact.js", permittedCredentialNames: ["BUILD_CREDENTIAL"], credentialNames: {}, sameUserExposureAccepted: true, syncedExposureAccepted: false, policy: { path: policy, digest: swapDigest(policy) } } }));
    nativeProcess = Bun.spawn([helper, source, deployment], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" }); reader = nativeProcess.stdout.getReader(); let pending = "";
    const line = () => withTimeout(10, async () => { while (!pending.includes("\n")) { const chunk = await reader!.read(); if (chunk.done) throw new Error("preflight_native_ended"); pending += new TextDecoder().decode(chunk.value); } const index = pending.indexOf("\n"), result = pending.slice(0, index).trim(); pending = pending.slice(index + 1); return result; }, () => new Error("STALE: preflight native receipt"));
    const fields = (await line()).split(" "), lease = { owner: { pid: Number(fields[1]), createdAt: fields[2]! }, sourceGeneration: Number(fields[3]), generation: Number(fields[4]) }, pipeName = `managed-owner-${lease.owner.pid}-${lease.owner.createdAt}`;
    nativeProcess.stdin.write(`MANAGED ${pipeName}\n`); await nativeProcess.stdin.flush(); expect(await line()).toBe("MANAGED");
    owner = new NativeManagedOwner({ binary: helper, pipeName, privateWorkingDirectory: deployment, lease, credential: async () => { throw new Error("preflight_no_credentials"); } });
    const controllerConfig = join(root, "controller.json"); writeFileSync(controllerConfig, JSON.stringify({ root: deployment, helper, pipe: pipeName, lease, worker, sourceConfig: configuration, steps: 1 }));
    const launchId = "preflight-controller", controller = { launchId, ...await owner.startController({ launchId, program: process.execPath, args: ["--no-env-file", join(root, "controller.js"), controllerConfig], workingDirectory: deployment }, "fixture-prepared", AbortSignal.timeout(20000)) };
    await owner.bootstrapController(launchId, JSON.stringify({ controller }), AbortSignal.timeout(20000));
    const custody = { helper: { program: helper, digest: swapDigest(helper) }, pipeName, lease: await owner.currentLease(AbortSignal.timeout(5000)), roots: await owner.roots(AbortSignal.timeout(5000)), directories: await owner.registeredDirectories(AbortSignal.timeout(5000)), controller };
    const own = selfEditProcessIdentity();
    for (const kind of ["missing_native", "outsider", "outsider_resume", "missing_env_flag", "wrong_entry", "foreign_directory", "generation_file_as_directory"] as const) {
      console.log(`[worker-preflight] ${kind}: captured storage-open witness must remain zero`);
      const operationId = randomUUID(), directory = join(jobRoot, "source", "1", operationId); mkdirSync(directory, { recursive: true }); await trustedSecretFiles.restrictDirectory(directory);
      const intent = { operationId, jobName: `Local\\selfedit-${operationId}`, jobId, attempt: 1, sessionId, owner: { processId: controller.process.pid, creationTime: controller.process.createdAt } };
      const intentPath = join(directory, `${operationId}.intent.json`), config = join(directory, "config.json"), outputPath = join(directory, "result.json"); publishSwapFile(intentPath, JSON.stringify(intent)); publishSwapFile(config, readFileSync(configuration));
      const manifest = kind === "wrong_entry" ? join(root, "controller.js.manifest.json") : worker + ".manifest.json";
      const envelope = { version: 1, kind: "source_job", jobId, startAttempt: 1, tenant: "default", deploymentId: custody.directories.deploymentId, config: { path: config, digest: swapDigest(config) }, policy: { path: policy, digest: swapDigest(policy) }, launch: { manifest: { path: manifest, digest: swapDigest(manifest) } },
        custody: kind === "missing_native" ? { ...custody, pipeName: "missing-preflight-owner" } : kind === "foreign_directory" || kind === "generation_file_as_directory" ?
          { ...custody, directories: { ...custody.directories, sourceDirectoryFileId: kind === "foreign_directory" ? "0".repeat(48) : custody.roots.sourceFileId } } : custody,
        operation: { directory, intent: { path: intentPath, digest: swapDigest(intentPath) } },
        mode: kind === "outsider_resume" ? { kind: "resume", priorSource: { directory, intent: { path: intentPath, digest: swapDigest(intentPath) }, controller } } : { kind: "initial" }, outputPath };
      const envelopePath = join(directory, "envelope.json"); publishSwapFile(envelopePath, JSON.stringify(envelope));
      const args = ["--no-install", ...(kind === "missing_env_flag" ? [] : ["--no-env-file"]), worker, "--envelope", envelopePath, "--digest", swapDigest(envelopePath)];
      let diagnostic = "";
      const stopped = await runSelfEditOwnedProcess({ owner: own, operationId, jobId, attempt: 1, sessionId, executable: process.execPath, arguments: args, cwd: directory, environment: { SystemRoot: process.env["SystemRoot"]! }, timeoutMs: 20000, signal: AbortSignal.timeout(25000), receiptPath: join(directory, `${operationId}.json`), receive: chunk => { diagnostic += chunk.toString(); if (diagnostic.length > 8192) throw new Error("preflight_diagnostic_bound"); } });
      expect(stopped).toMatchObject({ exitCode: 1, activeProcesses: 0, timedOut: false }); expect(existsSync(database)).toBe(false); expect(existsSync(outputPath)).toBe(false);
      if (kind === "outsider" || kind === "outsider_resume") expect(diagnostic).toContain("source_worker_membership_unconfirmed");
      if (kind === "missing_env_flag") expect(diagnostic).toContain("source_worker_launch_flags_required");
      if (kind === "wrong_entry") expect(diagnostic).toContain("source_worker_launch_identity_invalid");
      if (kind === "foreign_directory" || kind === "generation_file_as_directory") expect(diagnostic).toContain("source_worker_directory_scope_invalid");
    }
    console.log("[worker-preflight] actual retained-controller member: storage witness opens once, missing canonical job still refuses");
    publishSwapFile(join(deployment, "fixture-step-0.json"), JSON.stringify({ jobId, sessionId, attempt: 1, mode: { kind: "initial" }, deadline: Date.now() + 120000 }));
    const resultPath = join(deployment, "fixture-done-0.json");
    await withTimeout(60, async () => { while (!existsSync(resultPath)) { if (existsSync(join(deployment, "fixture-refusal.json"))) throw new Error("preflight_controller_refused"); await Bun.sleep(50); } }, () => new Error("STALE: preflight member"));
    const result = JSON.parse(readFileSync(resultPath, "utf8")); expect(result.receipt).toMatchObject({ exitCode: 1, activeProcesses: 0, timedOut: false }); expect(existsSync(database)).toBe(true); expect(result.result).toBeNull();
    writeFileSync(join(deployment, "fixture-finish"), "done");
  } finally {
    if (owner) { await owner.currentLease(AbortSignal.timeout(5000)).catch(() => undefined); await owner.shutdown(AbortSignal.timeout(15000)).catch(() => undefined); }
    if (nativeProcess && nativeProcess.exitCode === null) await withTimeout(20, () => nativeProcess!.exited, () => new Error("STALE: preflight shutdown"));
    reader?.releaseLock(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 180000);
