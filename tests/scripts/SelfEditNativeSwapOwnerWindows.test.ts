import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { withTimeout } from "@agent-harness/core/Async";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";
import { scriptBundleFiles } from "../../scripts/selfedit/Artifacts";
import { placeSwapArtifact, swapDigest } from "../../scripts/selfedit/SwapFiles";
import { createClient } from "@agent-harness/client-sdk";
import { SCHEMA_VERSION } from "@agent-harness/storage";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";

test.each(["runtime_read", "terminal_stop"])("native S6 adapter %s requires actual source exit and controller accounting", async mode => {
  if (process.platform !== "win32") return;
  const container = mkdtempSync(join(tmpdir(), "native-swap-owner-")), root = join(container, "deployment"), common = join(container, "common"), binary = join(container, "owner.exe"); mkdirSync(common);
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined, owner: NativeManagedOwner | undefined;
  try {
    await trustedSecretFiles.restrictDirectory(container);
    const built = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 20000, windowsHide: true });
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    const members = join(container, "members.exe");
    const memberBuild = Bun.spawnSync(["rustc", "--edition", "2021", "tests/scripts/fixtures/ManagedJobMembers.rs", "-o", members], { timeout: 15000, windowsHide: true });
    if (memberBuild.exitCode !== 0) throw new Error(memberBuild.stderr.toString());
    const extra = join(container, "extra.exe");
    const extraBuild = Bun.spawnSync(["rustc", "--edition", "2021", "tests/scripts/fixtures/ManagedIdleConsumer.rs", "-o", extra], { timeout: 15000, windowsHide: true });
    if (extraBuild.exitCode !== 0) throw new Error(extraBuild.stderr.toString());
    const engine = join(container, "engine.js");
    const bundled = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", "tests/scripts/fixtures/ManagedApiEngine.ts", engine, "--script", "--minify"], { timeout: 30000, windowsHide: true });
    if (bundled.exitCode !== 0) throw new Error(bundled.stderr.toString());
    const worker = join(container, "RuntimeWorker.js");
    const workerBuild = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", "scripts/selfedit/RuntimeWorker.ts", worker, "--script", "--minify"], { timeout: 30000, windowsHide: true });
    if (workerBuild.exitCode !== 0) throw new Error(workerBuild.stderr.toString());
    console.info("native S6 adapter: helper and script closure built");
    child = Bun.spawn([binary, join(common, "self-edit-source-owner"), root], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = () => withTimeout(5, async () => { while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("native owner exited"); pending += new TextDecoder().decode(chunk.value); } const at = pending.indexOf("\n"), value = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return value; }, () => new Error("STALE: native S6 owner"));
    const fields = (await line()).split(" ");
    const lease = { owner: { pid: Number(fields[1]), createdAt: fields[2]! }, sourceGeneration: Number(fields[3]), generation: Number(fields[4]) }, pipeName = `native-swap-${lease.owner.pid}`;
    child.stdin.write(`MANAGED ${pipeName}\n`); await child.stdin.flush(); expect(await line()).toBe("MANAGED"); child.stdin.end(); reader.releaseLock();
    owner = new NativeManagedOwner({ binary, pipeName, privateWorkingDirectory: root, lease, credential: async () => "synthetic-native-swap-token" });
    const data = join(root, "data"); mkdirSync(data);
    const signal = AbortSignal.timeout(125000), initial = await owner.launch({ launchId: "previous", program: process.execPath, args: ["--no-install", "--no-env-file", engine, data], workingDirectory: root, connectionRef: "previous-ref", credentialRef: "fixture-secret" }, signal);
    console.info("native S6 adapter: real API engine listening");
    const retained = JSON.parse(readFileSync(join(data, "session.json"), "utf8"));
    const header = { receipt_id: "previous-ref", generation: initial.generation, deadline: Date.now() + 5000 };
    for (const command of [{ ...header, request_id: "fixture-probe", kind: "probe" as const, caller: { id: "fixture", kind: "user" as const, name: null }, session_id: retained.sessionId, cursor: retained.cursor },
      { ...header, request_id: "fixture-ack", kind: "ack" as const, session_id: retained.sessionId, cursor: retained.cursor }, { ...header, request_id: "fixture-release", kind: "release" as const }]) {
      expect((await owner.control("previous", command, signal)).ok).toBe(true);
    }
    const client = createClient({ baseUrl: `http://127.0.0.1:${initial.port}`, token: "synthetic-native-swap-token" });
    let jobId: string;
    try { const made = await client.selfEdit.create({ requestId: "native-runtime-read", sessionId: retained.sessionId, issueId: null,
      target: { repoIdentity: common, baseCheckout: common, baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: (await owner.registeredDirectories(AbortSignal.timeout(5000))).deploymentId, deployedBuildId: retained.buildId },
      authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: false, localMerge: true, restart: true, commands: [{ purpose: "gate", argv: ["git", "status"], timeoutMs: 1000 }] }, deadline: new Date(Date.now() + 150000).toISOString() });
      jobId = made.jobId;
      if (mode === "terminal_stop") expect((await client.selfEdit.cancel({ jobId, commandId: "native-stop-before-effects", expectedRevision: made.revision })).phase).toBe("cancelled");
    }
    finally { await client.close(); }
    const bundle = scriptBundleFiles(`${engine}.manifest.json`), swapRoot = join(root, "jobs", jobId, "swap"); mkdirSync(swapRoot, { recursive: true });
    const artifact = { kind: "trusted_bun_script" as const, path: `${engine}.manifest.json`, digest: swapDigest(`${engine}.manifest.json`), buildId: bundle.manifest.buildId, runtime: bundle.manifest.runtime, args: [data] };
    const activated = join(swapRoot, "artifacts", artifact.digest, basename(artifact.path));
    for (const file of bundle.files.filter(file => file.path !== process.execPath)) { const target = join(dirname(activated), relative(container, file.path)); mkdirSync(dirname(target), { recursive: true }); placeSwapArtifact(file.path, target, file.digest); }
    const output = join(root, "result.json"), controllerId = "adapter-controller";
    const config = { mode, binary, members, extra, pipeName, lease, root, common, controllerId, output, activated, jobId, sessionId: retained.sessionId, worker,
      previous: { launchId: "previous", connectionRef: "previous-ref", credentialRef: "fixture-secret", birth: { generation: initial.generation, process: initial.process } },
      plan: { deploymentId: (await owner.registeredDirectories(AbortSignal.timeout(5000))).deploymentId, jobId, attempt: 1, leaseGeneration: lease.generation, sourceMerged: true, sourceSha: "a".repeat(40), root: swapRoot,
        database: { provider: "libsql", path: join(data, "engine.db"), expectedSchemaVersion: SCHEMA_VERSION }, previous: artifact, candidate: artifact } };
    const controller = await owner.startController({ launchId: controllerId, program: process.execPath, args: ["--no-env-file", resolve("tests/scripts/fixtures/NativeSwapController.ts")], workingDirectory: root }, JSON.stringify(config), signal);
    await owner.bootstrapController(controllerId, JSON.stringify({ generation: controller.generation }), signal);
    console.info("native S6 adapter: retained controller bootstrapped");
    let lastStage = "";
    await withTimeout(mode === "terminal_stop" ? 125 : 105, async () => { while (!existsSync(output)) {
      const progress = join(root, "fixture-progress.json");
      if (existsSync(progress)) { const stage = JSON.parse(readFileSync(progress, "utf8")).stage; if (stage !== lastStage) { lastStage = stage; console.info(`native S6 adapter: ${stage}`); } }
      await Bun.sleep(50);
    } }, () => new Error("STALE: native S6 adapter proof"));
    const result = JSON.parse(readFileSync(output, "utf8"));
    if (result.error) console.info(JSON.stringify(result));
    expect(result).not.toHaveProperty("error");
    if (mode === "terminal_stop") expect(result).toMatchObject({ terminalStopped: true, extraRefused: true, missingRefused: true, sourceActiveProcesses: 0 });
    else {
      expect(result).toMatchObject({ privateHealth: true, oldStopped: true, extraRefused: true, missingRefused: true, candidateStopped: true, probation: true, rehydrated: true, callerRefused: true, runtimeRead: true, retiringWorker: true, rollbackWorker: true, sourceActiveProcesses: 0 });
      expect(result.witness.eventSeq).toBeGreaterThan(0);
    }
    expect(JSON.stringify(result)).not.toContain("synthetic-native-swap-token");
  } finally {
    if (owner && child?.exitCode === null) { await owner.currentLease(AbortSignal.timeout(3000)); await owner.shutdown(AbortSignal.timeout(15000)); }
    if (child) expect(await withTimeout(5, () => child!.exited, () => new Error("STALE: native S6 owner shutdown"))).toBe(0);
    rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 170000);
