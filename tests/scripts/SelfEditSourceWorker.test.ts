import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sourceWorkerEnvelopeSchema, sourceWorkerConfigSchema, sourceWorkerHostOptions, readSourceWorkerReference, sourceWorkerResultSchema, assertSourceWorkerLaunchFlags, closeSourceWorkerResources } from "../../scripts/selfedit/SourceWorker";
import { AiPermissionMode } from "@agent-harness/agent";
import { selfEditDeploymentId } from "@agent-harness/core";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
function scope() {
  const root = mkdtempSync(join(tmpdir(), "source-worker-contract-")); roots.push(root);
  const ref = { path: join(root, "config.json"), digest: "a".repeat(64) }, identity = { pid: process.pid, createdAt: "123" };
  const envelope = sourceWorkerEnvelopeSchema.parse({ version: 1, kind: "source_job", jobId: "synthetic", startAttempt: 1, tenant: "synthetic", deploymentId: selfEditDeploymentId("d".repeat(48)), config: ref, policy: { path: join(root, "jobs", "synthetic", "policy.json"), digest: ref.digest },
    custody: { helper: { program: join(root, "owner.exe"), digest: ref.digest }, pipeName: "synthetic", lease: { sourceGeneration: 1, generation: 1, owner: identity },
      roots: { sourceRoot: join(root, "source"), deploymentRoot: root, sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
      directories: { sourceRoot: join(root, "source"), deploymentRoot: root, sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId: selfEditDeploymentId("d".repeat(48)) }, controller: { launchId: "fixture", generation: 1, process: identity } },
    operation: { directory: root, intent: ref }, launch: { manifest: ref }, mode: { kind: "initial" }, outputPath: join(root, "result.json") });
  const storageUrl = `libsql:${join(root, "data", "engine.db")}`;
  const config = sourceWorkerConfigSchema.parse({ version: 1, storageUrl, hostOptions: { tenant: "synthetic", plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: storageUrl } }],
    agent: { model: "fake:scripted", settings: { permissions: { mode: AiPermissionMode.Bypass, denyCommands: ["git push*"] } } } }, git: { program: join(root, "git.exe"), digest: ref.digest },
    source: { repoName: "repo", builder: "agent_builder", reviewer: "agent_reviewer", artifactKind: "bun_script_bundle", artifactRelativePath: "artifact.js.manifest.json", permittedCredentialNames: ["BUILD_CREDENTIAL"], credentialNames: {},
      sameUserExposureAccepted: true, syncedExposureAccepted: false, policy: ref } });
  return { root, envelope, config };
}
test.each(["missing_directories", "wrong_deployment", "malformed_directory_id", "wrong_directory_deployment"])("worker directory contract refuses %s without a legacy fallback", kind => {
  const { envelope } = scope();
  if (kind === "missing_directories") expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, custody: { ...envelope.custody, directories: undefined } }).success).toBe(false);
  if (kind === "wrong_deployment") expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, deploymentId: "unregistered" }).success).toBe(false);
  if (kind === "malformed_directory_id") expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, custody: { ...envelope.custody, directories: { ...envelope.custody.directories, deploymentDirectoryFileId: "invalid" } } }).success).toBe(false);
  if (kind === "wrong_directory_deployment") expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, custody: { ...envelope.custody, directories: { ...envelope.custody.directories, deploymentId: "unregistered" } } }).success).toBe(false);
});

test("worker preserves explicit captured agent grants/denials and required script artifact kind", () => {
  const { envelope, config } = scope(), original = structuredClone(config.hostOptions.agent);
  const options = sourceWorkerHostOptions(config, envelope);
  expect(options.agent).toEqual(original as typeof options.agent);
  expect(config.source.artifactKind).toBe("bun_script_bundle");
  expect(Object.hasOwn(options.modules, "@agent-harness/plugin-providers/Fake")).toBe(true);
  expect(sourceWorkerConfigSchema.safeParse({ ...config, source: { ...config.source, artifactKind: undefined } }).success).toBe(false);
});
test.each(["unknown_envelope", "resume_without_prior", "unknown_custody", "module", "raw_env", "raw_token", "raw_approver", "storage_mismatch", "network_storage", "outside_data", "host_override"])("private source configuration refuses %s", kind => {
  const { envelope, config } = scope();
  if (kind === "unknown_envelope") { expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, allow: true }).success).toBe(false); return; }
  if (kind === "resume_without_prior") { expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, mode: { kind: "resume" } }).success).toBe(false); return; }
  if (kind === "unknown_custody") { expect(sourceWorkerEnvelopeSchema.safeParse({ ...envelope, custody: { ...envelope.custody, stopped: true } }).success).toBe(false); return; }
  const host = config.hostOptions;
  if (kind === "module") host.plugins = [{ id: "storage", module: "file:///untrusted.ts" }];
  if (kind === "raw_env") host.secrets = { providers: ["env"], env: { BUILD_CREDENTIAL: "synthetic_canary" } };
  if (kind === "raw_token") host.agent = { model: "fake:scripted", token: "synthetic_canary" };
  if (kind === "raw_approver") host.agent = { model: "fake:scripted", approver: { allow: true } };
  if (kind === "storage_mismatch") config.storageUrl += "-different";
  if (kind === "network_storage") { config.storageUrl = "postgres://synthetic.invalid/unused"; host.plugins = [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: config.storageUrl } }]; }
  if (kind === "outside_data") { config.storageUrl = `libsql:${join(envelope.custody.roots.deploymentRoot, "outside.db")}`; host.plugins = [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: config.storageUrl } }]; }
  if (kind === "host_override") host.approver = true;
  expect(() => sourceWorkerHostOptions(config, envelope)).toThrow("source_worker_");
});
test.each(["valid", "digest", "malformed", "missing", "broad_mode"])("existing secret-file owner verifies bounded private metadata: %s", async kind => {
  const { root } = scope(); await trustedSecretFiles.restrictDirectory(root);
  const path = join(root, "private.json"), bytes = kind === "malformed" ? '{"BUILD_CREDENTIAL":"synthetic_canary"' : '{"version":1}';
  if (kind !== "missing") writeFileSync(path, bytes, { mode: 0o600 });
  if (kind === "broad_mode") {
    if (process.platform === "win32") {
      const tools = join(process.env["SystemRoot"]!, "System32", "icacls.exe");
      expect(Bun.spawnSync([tools, path, "/grant", "*S-1-1-0:(R)"], { timeout: 5000, windowsHide: true }).exitCode).toBe(0);
    } else chmodSync(path, 0o644);
  }
  const ref = { path, digest: kind === "digest" ? "b".repeat(64) : hash(bytes) };
  if (kind === "valid") expect(await readSourceWorkerReference(ref)).toEqual({ version: 1 });
  else await expect(readSourceWorkerReference(ref)).rejects.toThrow("source_worker_private_reference_invalid");
}, 10000);
test("private reference detaches caller mutation while native ACL verification is pending", async () => {
  const { root } = scope(); await trustedSecretFiles.restrictDirectory(root);
  const path = join(root, "first.json"), replacement = join(root, "replacement.json"), bytes = '{"version":1}';
  writeFileSync(path, bytes, { mode: 0o600 }); writeFileSync(replacement, '{"version":2}', { mode: 0o600 });
  const reference = { path, digest: hash(bytes) }, pending = readSourceWorkerReference(reference);
  reference.path = replacement; reference.digest = hash('{"version":2}');
  expect(await pending).toEqual({ version: 1 });
}, 10000);

test("Runtime result reference bound can expand to one MiB without expanding default metadata reads", async () => {
  const { root } = scope(); await trustedSecretFiles.restrictDirectory(root);
  const path = join(root, "bounded-result.json"), value = "x".repeat(256 * 1024), bytes = JSON.stringify(value);
  writeFileSync(path, bytes, { mode: 0o600 }); const reference = { path, digest: hash(bytes) };
  await expect(readSourceWorkerReference(reference)).rejects.toThrow("source_worker_private_reference_invalid");
  expect(await readSourceWorkerReference(reference, 1024 * 1024)).toBe(value);
  for (const limit of [0, -1, 1.5, 1024 * 1024 + 1]) await expect(readSourceWorkerReference(reference, limit)).rejects.toThrow("source_worker_private_reference_invalid");
}, 10000);
test("source results contain only sanitized canonical identity and outcome references", () => {
  const result = { version: 1, kind: "source_result", jobId: "fixture", attempt: 1, revision: 3, phase: "blocked", sourceMerged: false, process: { pid: 123, createdAt: "123" } } as const;
  expect(sourceWorkerResultSchema.parse(result)).toEqual(result);
  expect(sourceWorkerResultSchema.safeParse({ ...result, credential: "synthetic_canary" }).success).toBe(false);
});

test.each([[], ["--no-install"], ["--no-env-file"], ["--no-install", "--no-env-file"]].map(flags => ({ flags })))("worker requires both exact launch flags (%#)", ({ flags }) => {
  if (flags.length === 2) expect(() => assertSourceWorkerLaunchFlags(flags)).not.toThrow();
  else expect(() => assertSourceWorkerLaunchFlags(flags)).toThrow("source_worker_launch_flags_required");
});

test.each(["ordinary", "observer", "runtime", "both"])("worker cleanup attempts each owner and refuses uncertain completion: %s", async failure => {
  const closed: string[] = []; let published = false;
  const run = async () => {
    await closeSourceWorkerResources({ close: async () => { closed.push("observer"); if (failure === "observer" || failure === "both") throw new Error("private_close_canary"); } },
      { close: async () => { closed.push("runtime"); if (failure === "runtime" || failure === "both") throw new Error("private_close_canary"); } });
    published = true;
  };
  if (failure === "ordinary") await run(); else await expect(run()).rejects.toThrow("source_worker_cleanup_unconfirmed");
  expect(closed).toEqual(["observer", "runtime"]); expect(published).toBe(failure === "ordinary");
});
