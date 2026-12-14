import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { withTimeout } from "@agent-harness/core/Async";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { NativeManagedOwner } from "../../scripts/selfedit/ManagedOwner";

test.skipIf(process.platform !== "win32")("registered swap storage closure executes under actual retained controller custody", async () => {
  const container = mkdtempSync(join(tmpdir(), "driver-swap-io-")), root = join(container, "deployment"), common = join(container, "common"), binary = join(container, "owner.exe"); mkdirSync(common);
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined, owner: NativeManagedOwner | undefined;
  try {
    await trustedSecretFiles.restrictDirectory(container);
    const built = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 20000, windowsHide: true });
    if (built.exitCode !== 0) throw new Error("fixture_helper_build_refused");
    console.info("registered swap I/O: native helper built");
    child = Bun.spawn([binary, join(common, "self-edit-source-owner"), root], { env: {}, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = () => withTimeout(5, async () => { while (!pending.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("fixture_owner_exited"); pending += new TextDecoder().decode(chunk.value); } const at = pending.indexOf("\n"), value = pending.slice(0, at).trim(); pending = pending.slice(at + 1); return value; }, () => new Error("STALE: swap I/O owner handshake"));
    const fields = (await line()).split(" "), lease = { owner: { pid: Number(fields[1]), createdAt: fields[2]! }, sourceGeneration: Number(fields[3]), generation: Number(fields[4]) }, pipeName = `driver-swap-io-${fields[1]}`;
    child.stdin.write(`MANAGED ${pipeName}\n`); await withTimeout(5, async () => child!.stdin.flush(), () => new Error("STALE: swap I/O owner input"));
    expect(await line()).toBe("MANAGED"); child.stdin.end(); reader.releaseLock();
    owner = new NativeManagedOwner({ binary, pipeName, privateWorkingDirectory: root, lease, credential: async () => { throw new Error("fixture_no_engine_credentials"); } });
    const storage = join(root, "storage", "SwapStorageWorker.js"); mkdirSync(join(root, "storage"));
    const bundle = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", "scripts/BuildSidecar.ts", "scripts/selfedit/SwapStorageWorker.ts", storage, "--script", "--minify"], { timeout: 30000, windowsHide: true });
    if (bundle.exitCode !== 0) throw new Error("fixture_storage_build_refused");
    const config = { binary, pipeName, lease, root, common, storageManifest: `${storage}.manifest.json`, controllerId: "storage-controller", output: join(root, "result.json") };
    const controller = await owner.startController({ launchId: config.controllerId, program: process.execPath, args: ["--no-install", "--no-env-file", resolve("tests/scripts/fixtures/DriverSwapIoController.ts")], workingDirectory: root }, JSON.stringify(config), AbortSignal.timeout(30000));
    await owner.bootstrapController(config.controllerId, JSON.stringify(controller), AbortSignal.timeout(30000));
    console.info("registered swap I/O: actual retained controller bootstrapped");
    await withTimeout(90, async () => { while (!existsSync(config.output)) { await owner!.currentLease(AbortSignal.timeout(5000)); const observed = await owner!.observeController(config.controllerId, AbortSignal.timeout(5000)); if (observed.kind === "stopped") throw new Error("fixture_controller_exited_without_result"); await Bun.sleep(200); } }, () => new Error("STALE: registered swap I/O proof"));
    const result = JSON.parse(readFileSync(config.output, "utf8"));
    expect(result).not.toHaveProperty("error");
    expect(result).toEqual({ placement: true, productionPlacement: true, snapshot: true, stopped: true, malformedRefused: 3, pinnedFiles: 3, environment: "minimum" });
  } finally {
    if (owner && child?.exitCode === null) { await owner.currentLease(AbortSignal.timeout(3000)); await owner.shutdown(AbortSignal.timeout(15000)); }
    else if (child?.exitCode === null) child.kill();
    if (child) await withTimeout(5, () => child!.exited, () => new Error("STALE: swap I/O cleanup"));
    const absolute = resolve(container); if (!absolute.startsWith(resolve(tmpdir()) + sep) || !absolute.includes("driver-swap-io-")) throw new Error("fixture_cleanup_scope_invalid");
    rmSync(absolute, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 160000);
