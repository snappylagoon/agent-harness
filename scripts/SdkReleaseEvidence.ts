import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { capturedFile, sdkEvidencePath } from "./ExternalSdkEvidence";
import { readSourceSnapshot, sourceBinding } from "./golden/Provenance";
import type { SourceBinding } from "./golden/Provenance";
import { COMPATIBILITY_SCHEMA_VERSION, inspectSdkOutput, SDK_RELEASE_KINDS, SDK_RELEASES } from "./SdkRelease";
import type { CompatibilityManifest, SdkReleaseOptions } from "./SdkRelease";
import { isWithinDirectory } from "./PluginSdkPaths";
import { goldenBunCommand } from "./golden/BunCommand";

type Binding = ReturnType<typeof capturedFile>;
type RunOutcome = { state: "running" } | { state: "exited"; status: number } |
  { state: "failed"; reason: "timeout" | "cancelled" | "capture"; message: string };
export type SdkReleaseEvidence = {
  schemaVersion: 1; producer: "sdk-release@1"; source: SourceBinding; exitCode: 0;
  compatibility: Binding; outputs: Record<string, Binding>; producers: Binding[]; command: Binding;
};
const ROOT = resolve(import.meta.dir, "..");
const TIMEOUT_MS = 15 * 60 * 1000;
const MAX_LOG_BYTES = 12 * 1024 * 1024;
export const sdkReleaseEvidenceSources = ["SdkRelease.ts", "ClientSdkRelease.ts", "PluginSdkRelease.ts", "UiSdkRelease.ts", "SdkReleaseEvidence.ts", "ExternalSdkEvidence.ts", "PluginSdkPaths.ts", "EnsureWorkspace.ts", "golden/Provenance.ts", "golden/BunCommand.ts"];
export function sdkReleaseRelativeBinding(root: string, binding: Binding): Binding {
  assert.ok(isWithinDirectory(binding.path, root) && root !== binding.path, "Release evidence file escaped its reference root");
  return { ...binding, path: relative(root, binding.path).split(sep).join("/") };
}
export function requireSdkReleaseSource(source: SourceBinding): void {
  assert.match(source.before ?? "", /^[a-f0-9]{40}$/);
  assert.equal(source.after, source.before, "Release source revision changed");
  assert.equal(source.cleanBefore, true, "Dirty source before release build");
  assert.equal(source.cleanAfter, true, "Dirty source after release build");
}

/** Guard existing replacement targets before the child can remove or rewrite them. */
export function preflightSdkReleaseOutput(out: string): void {
  sdkEvidencePath(out, true);
  sdkEvidencePath(join(out, "manifests", "compatibility.json"), true);
  sdkEvidencePath(join(out, "sdks"), true);
  const started = Date.now(); let count = 0;
  function visit(path: string) {
    if (Date.now() - started > 60_000 || ++count > 100_000) throw Error("STALE: SDK release output preflight");
    sdkEvidencePath(path, true);
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isDirectory()) for (const name of readdirSync(path)) visit(join(path, name));
    else assert.ok(stat.isFile() && stat.nlink === 1, "Non-file/hardlinked release output refused");
    if (count % 500 === 0) console.log("SDK release preflight: " + count + " entries");
  }
  visit(join(out, "manifests", "compatibility.json"));
  for (const kind of SDK_RELEASE_KINDS) visit(join(out, SDK_RELEASES[kind].outDir));
}

/** Reinspect what the child actually generated; never reconstruct missing release bytes. */
export function sdkReleaseOutputs(out: string, referenceRoot: string) {
  const manifestPath = sdkEvidencePath(join(out, "manifests", "compatibility.json"));
  const compatibility = capturedFile(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as CompatibilityManifest;
  assert.equal(manifest.schemaVersion, COMPATIBILITY_SCHEMA_VERSION, "Unsupported release manifest");
  assert.equal(manifest.generatedBy, "scripts/SdkRelease.ts", "Wrong release build owner");
  assert.deepEqual(Object.keys(manifest.sdks).sort(), [...SDK_RELEASE_KINDS].sort());
  const absolute: Binding[] = [compatibility], outputs: Record<string, Binding> = {};
  for (const kind of SDK_RELEASE_KINDS) {
    const sdk = manifest.sdks[kind], dir = sdkEvidencePath(join(out, SDK_RELEASES[kind].outDir));
    assert.ok(sdk.files["package.json"], "Missing generated SDK manifest");
    for (const [name, entry] of Object.entries(sdk.files)) {
      assert.ok(name && !isAbsolute(name) && !name.includes("\\") && name.split("/").every(part => part && part !== "." && part !== ".."), "Unsafe release file");
      const binding = capturedFile(join(dir, name));
      assert.equal(binding.sha256, entry.sha256, "Generated SDK digest differs from original manifest");
      assert.equal(binding.bytes, entry.size, "Generated SDK size differs from original manifest");
      absolute.push(binding); outputs[kind + "/" + name] = sdkReleaseRelativeBinding(referenceRoot, binding);
    }
    const inspected = inspectSdkOutput(dir, { kind, name: SDK_RELEASES[kind].name, version: manifest.version }, manifest.host, out);
    assert.ok(inspected.ok, "Generated SDK release inspection failed");
    if (inspected.ok) assert.deepEqual(inspected.sdk, sdk, "Generated SDK inventory differs from manifest");
  }
  return { manifest, compatibility: sdkReleaseRelativeBinding(referenceRoot, compatibility), outputs, absolute };
}

// RUNNING + exit -> EXITED; timeout/cancel/read error -> FAILED. Late exits
// cannot clear failure. Only EXITED(0) with complete streams may be sealed.
async function releaseCommand(root: string, out: string, log?: (line: string) => void) {
  const [executable, ...args] = goldenBunCommand([process.execPath, join(root, "scripts", "SdkRelease.ts"), "--out", out], false);
  const startedAt = Date.now();
  const child = Bun.spawn([executable!, ...args], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS + 5000, killSignal: "SIGKILL" });
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  let outcome: RunOutcome = { state: "running" }, bytes = 0, lastOutputAt = startedAt;
  const current = (): RunOutcome => outcome;
  let cleanupError: string | undefined;
  function stopOwnedChild() {
    if (child.exitCode !== null) return;
    if (process.platform === "win32") {
      const stopped = Bun.spawnSync(["taskkill.exe", "/PID", String(child.pid), "/T", "/F"], { stdout: "ignore", stderr: "pipe", timeout: 5000 });
      if (stopped.exitCode !== 0 && child.exitCode === null) cleanupError = "Owned release process tree cleanup failed: " + new TextDecoder().decode(stopped.stderr);
    }
    try { if (child.exitCode === null) child.kill("SIGKILL"); } catch (error) { cleanupError = "Owned release child cleanup failed: " + String(error); }
  }
  function fail(reason: "timeout" | "cancelled" | "capture", message: string) {
    if (current().state !== "running") return;
    outcome = { state: "failed", reason, message };
    stopOwnedChild();
    for (const reader of readers) void reader.cancel().catch(() => {});
  }
  const cancel = () => fail("cancelled", "SDK release capture cancelled");
  const timer = setTimeout(() => { if (current().state !== "running") return; process.stderr.write("STALE: SDK release build\n"); fail("timeout", "STALE: SDK release build"); }, TIMEOUT_MS);
  const progress = setInterval(() => {
    if (current().state !== "running") return;
    if (Date.now() - lastOutputAt >= 120_000) { process.stderr.write("STALE: SDK release output\n"); fail("timeout", "STALE: SDK release output"); return; }
    const line = `SDK release capture: running (${Math.floor((Date.now() - startedAt) / 1000)}s)`;
    try { if (log) log(line); else process.stdout.write(line + "\n"); }
    catch (error) { fail("capture", String(error)); }
  }, 10_000);
  process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
  async function pump(index: number) {
    const chunks: string[] = [], decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for (;;) {
        const item = await readers[index]!.read();
        if (item.done) break;
        lastOutputAt = Date.now();
        bytes += item.value.byteLength;
        if (bytes > MAX_LOG_BYTES) throw Error("Release output exceeds evidence log bound");
        const text = decoder.decode(item.value, { stream: true }); chunks.push(text);
        if (log) log(text); else (index === 0 ? process.stdout : process.stderr).write(text);
      }
      chunks.push(decoder.decode());
    } catch (error) { fail("capture", String(error)); }
    return chunks.join("");
  }
  try {
    const [stdout, stderr, status] = await Promise.all([pump(0), pump(1), child.exited]);
    if (current().state === "running") outcome = { state: "exited", status };
    const result = current();
    return { executable: executable!, pid: child.pid, parentPid: process.pid, cwd: root, args, startedAt, endedAt: Date.now(), status,
      timedOut: result.state === "failed" && result.reason === "timeout", complete: result.state === "exited" && !cleanupError, stdout, stderr, ...(cleanupError ? { cleanupError } : {}),
      ...(result.state === "failed" ? { captureError: result.message } : {}) };
  } finally {
    clearTimeout(timer); clearInterval(progress);
    process.removeListener("SIGINT", cancel); process.removeListener("SIGTERM", cancel);
    if (child.exitCode === null) { stopOwnedChild(); await child.exited; }
  }
}

/** Opt-in parent capture around the unchanged public release command. */
export async function captureSdkRelease(options: SdkReleaseOptions): Promise<CompatibilityManifest> {
  assert.equal(resolve(options.root ?? ROOT), ROOT, "Release evidence must execute its owning checkout");
  assert.equal(options.producers, undefined, "Release evidence refuses injected producers");
  assert.ok(options.evidence, "--evidence needs a fresh directory");
  assert.ok(process.versions.bun, "SDK release evidence requires the actual Bun runtime");
  const root = sdkEvidencePath(ROOT), referenceRoot = sdkEvidencePath(resolve(options.evidenceRoot ?? root));
  const out = sdkEvidencePath(options.out === undefined ? join(root, "dist") : resolve(options.out), true);
  const directory = sdkEvidencePath(resolve(root, options.evidence), true);
  assert.ok([root, out, directory].every(path => isWithinDirectory(path, referenceRoot)), "Release capture paths must stay inside the reference root");
  assert.ok(!isWithinDirectory(directory, out) && !isWithinDirectory(out, directory), "Release output and evidence directories must be separate");
  assert.ok(!isWithinDirectory(directory, root) || isWithinDirectory(directory, join(root, "work")) && directory !== join(root, "work"), "Release evidence belongs under ignored work/ or outside the checkout");
  assert.ok(!existsSync(directory), "Release evidence directory must be fresh");
  preflightSdkReleaseOutput(out);
  const before = await readSourceSnapshot(root);
  assert.ok(before.clean && before.revision, "Release evidence requires clean source before the build");
  const producers = sdkReleaseEvidenceSources.map(name => capturedFile(join(root, "scripts", name)));
  mkdirSync(dirname(directory), { recursive: true }); sdkEvidencePath(dirname(directory));
  mkdirSync(sdkEvidencePath(directory, true));
  const write = (name: string, value: unknown) => {
    const path = sdkEvidencePath(join(directory, name), true);
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    return capturedFile(path);
  };
  try {
    preflightSdkReleaseOutput(out);
    const command = await releaseCommand(root, out, options.log);
    const commandBinding = write("command.json", command);
    assert.ok(command.status === 0 && !command.timedOut && command.complete, "Release command failed or capture is incomplete");
    const release = sdkReleaseOutputs(out, referenceRoot);
    for (const binding of [...producers, commandBinding, ...release.absolute]) assert.deepEqual(capturedFile(binding.path), binding, "Release input/output changed during capture");
    const after = await readSourceSnapshot(root), source = sourceBinding(before, after);
    requireSdkReleaseSource(source);
    const evidence: SdkReleaseEvidence = { schemaVersion: 1, producer: "sdk-release@1", source, exitCode: 0,
      compatibility: release.compatibility, outputs: release.outputs,
      producers: producers.map(binding => sdkReleaseRelativeBinding(referenceRoot, binding)), command: sdkReleaseRelativeBinding(referenceRoot, commandBinding) };
    const proof = write("evidence.json", evidence);
    const line = "SDK_RELEASE_EVIDENCE " + JSON.stringify(sdkReleaseRelativeBinding(referenceRoot, proof));
    try { if (options.log) options.log(line); else console.log(line); } catch { /* Reporting cannot invalidate a sealed proof. */ }
    return release.manifest;
  } catch (error) {
    write("failure.json", { producer: "sdk-release@1", status: "failed", reason: String(error) });
    throw error;
  }
}
