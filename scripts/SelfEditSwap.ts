/** Trusted bounded S6 I/O. Managed installation/dispatch remains gated until S7. No token CLI is accepted. */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { z } from "zod";
import { assertManagedSupervisorAvailable } from "./selfedit/SupervisorLauncher";
import { snapshotProofSchema } from "./selfedit/Swap";
import { assertSwapDirectory, swapDigest } from "./selfedit/SwapFiles";
import { SwapArtifactKind, swapArtifactSchema } from "./selfedit/Swap";
import type { PrivateEndpoint, SwapIo } from "./selfedit/Swap";
import { PREFLIGHT_EVENT } from "../apps/agent-harness-api/src/PreflightContract";
import { SelfEditSwapIoProcess } from "./selfedit/SwapIoProcess";
import { scriptBundleFiles } from "./selfedit/Artifacts";
import type { NativePromotionFence } from "./selfedit/Lock";

export type SwapProcessOptions = { program: string; args: readonly string[]; workingDirectory: string; input?: string; env: Readonly<Record<string, string>>; signal: AbortSignal; timeoutMs: number };
/** All output stays private until a strict metadata decoder accepts it. Never inherit child stderr/environment. */
export function runSwapProcess(options: SwapProcessOptions): Promise<{ exitCode: number; stdout: string }> {
  assertSwapDirectory(options.workingDirectory);
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120_000 || options.signal.aborted) return Promise.reject(new Error("swap_process_refused"));
  return new Promise((resolveResult, reject) => {
    const child = spawn(options.program, [...options.args], { cwd: options.workingDirectory, env: { ...options.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = ""; let size = 0; let aborted = false; let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (aborted) return;
      aborted = true;
      child.kill();
      stopTimer = setTimeout(() => reject(new Error("swap_process_exit_unknown")), 2000);
    };
    const timeout = setTimeout(stop, options.timeoutMs);
    options.signal.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (data: Buffer) => { size += data.length; if (size > 64 * 1024) stop(); else stdout += data.toString("utf8"); });
    child.stderr.on("data", (data: Buffer) => { size += data.length; if (size > 64 * 1024) stop(); });
    child.stdin.on("error", stop);
    child.once("error", () => { cleanup(); reject(new Error("swap_process_unavailable")); });
    child.once("close", (code) => { cleanup(); if (aborted || code === null) reject(new Error("swap_process_stopped")); else resolveResult({ exitCode: code, stdout }); });
    function cleanup() { clearTimeout(timeout); clearTimeout(stopTimer); options.signal.removeEventListener("abort", stop); }
    child.stdin.end(options.input ?? "");
  });
}
const preflightMetadata = z.object({ event: z.literal(PREFLIGHT_EVENT), old_build_tolerates: z.boolean(), downgrade_refused: z.boolean(), stored_version: z.number().int().nullable(), build_version: z.number().int(), dropped_columns: z.array(z.unknown()) });
export function parsePreflight(stdout: string): { compatible: boolean; schemaVersion: number } | null {
  const reports = stdout.split(/\r?\n/).flatMap((line) => {
    try { const parsed = preflightMetadata.safeParse(JSON.parse(line)); return parsed.success ? [parsed.data] : []; } catch { return []; }
  });
  if (reports.length !== 1) return null;
  const report = reports[0]!;
  return { compatible: report.old_build_tolerates && !report.downgrade_refused && report.dropped_columns.length === 0 && report.stored_version !== null && report.build_version >= report.stored_version, schemaVersion: report.build_version };
}

export type RealSwapOptions = { bunProgram: string; privateWorkingDirectory: string; sanitizedEnv: Readonly<Record<string, string>>; fence: NativePromotionFence; sessionId: string; timeoutMs?: number; storageWorker?: string;
  /** Installed callers supply the registered whole closure; source-tree callers retain their explicit development path. */
  storageManifest?: { path: string; digest: string } };
export function realPorts(options: RealSwapOptions): SwapIo {
  options = { ...options, sanitizedEnv: Object.freeze({ ...options.sanitizedEnv }), storageManifest: options.storageManifest && Object.freeze({ ...options.storageManifest }) };
  const timeoutMs = options.timeoutMs ?? 15_000;
  const worker = options.storageWorker ?? resolve(import.meta.dir, "selfedit/SwapStorageWorker.ts");
  const workerDigest = swapDigest(worker);
  const processes = new SelfEditSwapIoProcess(options.fence, options.sessionId, options.privateWorkingDirectory, options.sanitizedEnv);
  const pinWorker = async () => {
    if (options.storageManifest) {
      const reference = options.storageManifest;
      if (swapDigest(reference.path) !== reference.digest) throw new Error("swap_storage_registration_changed");
      const bundle = scriptBundleFiles(reference.path);
      if (bundle.entryPath !== worker || bundle.manifest.runtime.program !== options.bunProgram) throw new Error("swap_storage_registration_changed");
      for (const file of bundle.files) await processes.pin(file.path, file.digest);
      if (swapDigest(reference.path) !== reference.digest || JSON.stringify(scriptBundleFiles(reference.path)) !== JSON.stringify(bundle)) throw new Error("swap_storage_registration_changed");
    } else await processes.pin(worker, workerDigest);
  };
  const run = (program: string, args: readonly string[], signal: AbortSignal) => processes.run(program, args, signal, timeoutMs);
  const json = async (endpoint: PrivateEndpoint, path: string, signal: AbortSignal): Promise<unknown> => {
    const url = new URL(endpoint.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.search || url.hash) throw new Error("swap_endpoint_refused");
    const response = await fetch(new URL(path, url), { headers: { authorization: `Bearer ${endpoint.token}` }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > 65536) throw new Error("swap_http_refused");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("swap_http_empty");
    let text = ""; let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read(); if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > 65536) throw new Error("swap_http_oversize");
        text += new TextDecoder().decode(chunk.value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => undefined); }
    return JSON.parse(text);
  };
  return {
    assertStopped: () => processes.assertStopped(),
    pinArtifact: async (artifact, path) => {
      const saved = swapArtifactSchema.parse(artifact);
      await processes.pin(path ?? saved.path, saved.digest);
      if (saved.kind === SwapArtifactKind.TrustedBunScript) for (const asset of scriptBundleFiles(path ?? saved.path).files) await processes.pin(asset.path, asset.digest);
    },
    storage: async (operation, source, destination, expected, signal) => {
      await pinWorker();
      const request = await processes.requestFile({ operation, source, destination, expected });
      const result = await run(options.bunProgram, ["--no-install", "--no-env-file", worker, "--request-file", request], signal);
      if (result.exitCode !== 0) throw new Error("swap_storage_failed");
      return snapshotProofSchema.parse(JSON.parse(result.stdout));
    },
    place: async (source, destination, expectedDigest, signal) => {
      await pinWorker();
      const request = await processes.requestFile({ operation: "place", source, destination, expectedDigest });
      const result = await run(options.bunProgram, ["--no-install", "--no-env-file", worker, "--request-file", request], signal);
      if (result.exitCode !== 0) throw new Error("swap_placement_failed");
    },
    preflight: async (program, args, snapshot, signal) => {
      // Invocation already distinguishes a compiled artifact from Bun + its pinned script.
      // Application flags follow the script path, so Bun never consumes the engine's --check.
      const checked = await run(program, [...args, "--check", "--check-database", snapshot], signal);
      const report = parsePreflight(checked.stdout);
      if (!report || checked.exitCode !== 0) return { compatible: false, schemaVersion: 0 };
      return report;
    },
    health: async (endpoint, expectedBuild, signal) => {
      try {
        const health = z.object({ ok: z.literal(true), data: z.object({ status: z.literal("ok"), build_id: z.literal(expectedBuild) }) }).parse(await json(endpoint, "/healthz", signal));
        const meta = z.object({ ok: z.literal(true), data: z.object({ build_id: z.literal(expectedBuild) }) }).parse(await json(endpoint, "/api/v1/harness/meta", signal));
        return health.data.build_id === meta.data.build_id;
      } catch { return false; }
    },
  };
}

/** No argv can supply endpoint credentials or silently take an unmanaged spawn path. */
export async function main(_argv: readonly string[]): Promise<number> {
  try { assertManagedSupervisorAvailable(); } catch { process.stderr.write("managed_supervisor_native_integration_unproven\n"); return 2; }
  return 2;
}
if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
