import { mkdirSync, mkdtempSync, statfsSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { ProcessRegistry, StepContext, StepResult } from "../Golden";
import { APP_TEST_FILE, AppShardEvidence, planAppShards, runAppShards } from "./AppShards";
import type { AppShard, AppShardResult } from "./AppShards";
import { goldenBunCommand } from "./BunCommand";
import { appExitConfirmed, spawnAppProcess } from "./AppProcess";

const MIB = 1024 * 1024;
export const APP_LIMITS = {
  shardOutputBytes: 2 * MIB,
  suiteOutputBytes: 32 * MIB,
  lineBytes: 64 * 1024,
  shardMs: 5 * 60 * 1000,
  exitGraceMs: 5000,
  childRssBytes: 2 * 1024 * MIB,
  freeMemoryBytes: 1024 * MIB,
  freeDiskBytes: 4 * 1024 * MIB,
} as const;

export class AppOutputBudget {
  private suiteBytes = 0;
  private shardBytes = 0;
  beginShard(): void { this.shardBytes = 0; }
  claim(bytes: number): void {
    this.shardBytes += bytes;
    this.suiteBytes += bytes;
    if (this.shardBytes > APP_LIMITS.shardOutputBytes || this.suiteBytes > APP_LIMITS.suiteOutputBytes) throw new Error("app output byte limit");
  }
}

export async function awaitAppChild(
  done: Promise<number>, stopped: Promise<void>,
  after: (fire: () => void, ms: number) => () => void = (fire, ms) => { const timer = setTimeout(fire, ms); return () => clearTimeout(timer); },
): Promise<number | undefined> {
  let cancel: () => void = () => undefined;
  try {
    return await Promise.race([done, stopped.then(() => new Promise<undefined>((resolveGrace) => {
      cancel = after(() => resolveGrace(undefined), APP_LIMITS.exitGraceMs);
    }))]);
  } finally { cancel(); }
}

export async function forceAndConfirmAppChild(
  done: Promise<number>, forceStop: () => void,
  after?: (fire: () => void, ms: number) => () => void,
): Promise<number> {
  const errors: unknown[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      forceStop();
      const code = await awaitAppChild(done, Promise.resolve(), after);
      if (code !== undefined) return code;
      errors.push(new Error("app exit and pipe drain unconfirmed"));
    } catch (error) { errors.push(error); }
  }
  throw new AggregateError(errors, "app forced cleanup unconfirmed after two attempts");
}

export type AppResourceSample = {
  hostFreeBytes: number; diskFreeBytes: number; runnerRssBytes: number; childRssBytes?: number; afterExit?: boolean;
};
export type AppResourceEvidence = {
  samples: number; childSamples: number;
  hostFreeFirstBytes: number; hostFreeLastBytes: number; hostFreeMinBytes: number;
  diskFreeMinBytes: number;
  runnerRssFirstBytes: number; runnerRssLastBytes: number; runnerRssMaxBytes: number;
  childRssFirstBytes?: number; childRssLastBytes?: number; childRssMaxBytes?: number;
  hostFreeAfterExitBytes?: number;
};

/** Constant-space measurements, with absent RSS kept distinct from a measured zero. */
export function recordAppResources(previous: AppResourceEvidence | undefined, sample: AppResourceSample): AppResourceEvidence {
  return {
    samples: (previous?.samples ?? 0) + 1,
    childSamples: (previous?.childSamples ?? 0) + (sample.childRssBytes === undefined ? 0 : 1),
    hostFreeFirstBytes: previous?.hostFreeFirstBytes ?? sample.hostFreeBytes,
    hostFreeLastBytes: sample.hostFreeBytes,
    hostFreeMinBytes: Math.min(previous?.hostFreeMinBytes ?? sample.hostFreeBytes, sample.hostFreeBytes),
    diskFreeMinBytes: Math.min(previous?.diskFreeMinBytes ?? sample.diskFreeBytes, sample.diskFreeBytes),
    runnerRssFirstBytes: previous?.runnerRssFirstBytes ?? sample.runnerRssBytes,
    runnerRssLastBytes: sample.runnerRssBytes,
    runnerRssMaxBytes: Math.max(previous?.runnerRssMaxBytes ?? sample.runnerRssBytes, sample.runnerRssBytes),
    ...(previous?.childSamples ? { childRssFirstBytes: previous.childRssFirstBytes, childRssLastBytes: previous.childRssLastBytes, childRssMaxBytes: previous.childRssMaxBytes } : {}),
    ...(sample.childRssBytes === undefined ? {} : {
      childRssFirstBytes: previous?.childRssFirstBytes ?? sample.childRssBytes,
      childRssLastBytes: sample.childRssBytes,
      childRssMaxBytes: Math.max(previous?.childRssMaxBytes ?? sample.childRssBytes, sample.childRssBytes),
    }),
    ...(previous?.hostFreeAfterExitBytes === undefined ? {} : { hostFreeAfterExitBytes: previous.hostFreeAfterExitBytes }),
    ...(sample.afterExit ? { hostFreeAfterExitBytes: sample.hostFreeBytes } : {}),
  };
}

export function appResourceProblem(freeMemory: number, freeDisk: number, rss = 0): string | undefined {
  if (![freeMemory, freeDisk, rss].every((n) => Number.isFinite(n) && n >= 0)) return "unreadable app resource sample";
  if (freeMemory < APP_LIMITS.freeMemoryBytes) return "app host free memory limit";
  if (freeDisk < APP_LIMITS.freeDiskBytes) return "app free disk limit";
  if (rss > APP_LIMITS.childRssBytes) return "app child RSS limit";
  return undefined;
}

/** Cap raw output before logging/parsing; unterminated lines cannot retain unbounded memory. */
export async function pumpAppOutput(stream: ReadableStream<Uint8Array>, claim: (bytes: number) => void, line: (line: string) => void, signal?: AbortSignal, onFailure?: (error: unknown) => void): Promise<void> {
  const reader = stream.getReader();
  const cancel = (): void => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const decoder = new TextDecoder();
  let rest = "";
  let discarding = false;
  const emit = (text: string): void => {
    rest += text;
    for (;;) {
      const end = rest.indexOf("\n");
      if (end < 0) break;
      if (Buffer.byteLength(rest.slice(0, end), "utf8") > APP_LIMITS.lineBytes) throw new Error("app output line limit");
      line(rest.slice(0, end).replace(/\r$/, ""));
      rest = rest.slice(end + 1);
    }
    if (Buffer.byteLength(rest, "utf8") > APP_LIMITS.lineBytes) throw new Error("app output line limit");
  };
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (!discarding) {
        try { claim(next.value.byteLength); emit(decoder.decode(next.value, { stream: true })); }
        catch (error) {
          if (!onFailure) throw error;
          discarding = true; rest = ""; onFailure(error);
        }
      }
    }
    if (!discarding) { emit(decoder.decode()); if (rest !== "") line(rest); }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function discoverApp(root: string): string[] {
  return [...new Bun.Glob("tests/app/**/*").scanSync({ cwd: root, onlyFiles: true, followSymlinks: false })]
    .map((p) => p.replaceAll("\\", "/")).filter((p) => APP_TEST_FILE.test(p));
}

export async function runAppSuite(ctx: StepContext, root: string, registry: ProcessRegistry, env: Record<string, string>): Promise<StepResult> {
  const shards = planAppShards(discoverApp(root));
  const parent = join(resolve(dirname(ctx.logPath)), "work");
  mkdirSync(parent, { recursive: true });
  const runDir = mkdtempSync(join(parent, "G00-app-"));
  writeFileSync(join(runDir, "plan.json"), `${JSON.stringify(shards, null, 2)}\n`, { flag: "wx" });
  ctx.log(`APP PLAN ${shards.length} shards, ${shards.reduce((n, s) => n + s.files.length, 0)} files; ${runDir}`);
  const budget = new AppOutputBudget();
  const records: { id: string; files: readonly string[]; result: AppShardResult }[] = [];
  const run = async (shard: AppShard): Promise<AppShardResult> => {
    const dir = join(runDir, shard.id);
    mkdirSync(dir, { recursive: true });
    let measurements: AppResourceEvidence | undefined;
    let trigger: { reason: string; sample: AppResourceSample } | undefined;
    const resources = (rss?: number, afterExit = false): string | undefined => {
      try {
        const disk = statfsSync(runDir);
        const sourceDisk = statfsSync(root);
        const hostFreeBytes = freemem();
        const diskFreeBytes = Math.min(disk.bavail * disk.bsize, sourceDisk.bavail * sourceDisk.bsize);
        const sample = { hostFreeBytes, diskFreeBytes, runnerRssBytes: process.memoryUsage().rss, ...(rss === undefined ? {} : { childRssBytes: rss }), afterExit };
        measurements = recordAppResources(measurements, sample);
        const reason = appResourceProblem(hostFreeBytes, diskFreeBytes, rss ?? 0);
        if (reason !== undefined && !afterExit && trigger === undefined) trigger = { reason, sample };
        return reason;
      } catch { return "unreadable app resource sample"; }
    };
    const persistResources = (reason?: string): void => {
      const report = { limits: APP_LIMITS, measurements, trigger, ...(reason === undefined ? {} : { stopReason: reason }) };
      writeFileSync(join(dir, "resources.json"), JSON.stringify(report, null, 2), { flag: "wx" });
      ctx.log(`APP RESOURCES ${shard.id} ${JSON.stringify(report)}`);
    };
    const before = resources();
    if (before !== undefined || ctx.signal.aborted) {
      const reason = before ?? "cancelled";
      persistResources(reason);
      return { tests: { passed: 0, failed: 0, skipped: 0 }, reason, halt: true };
    }
    for (const sub of ["data", "files", "trace", "workspaces", "cache"]) mkdirSync(join(dir, sub), { recursive: true });
    const childEnv: Record<string, string | undefined> = { ...process.env, ...env };
    // Inherited runtime preloads, debugging and heap-dump flags are outside this shard's contract.
    for (const name of Object.keys(childEnv)) if (/^(?:BUN_OPTIONS|NODE_OPTIONS|BUN_INSPECT.*|JSC_.*)$/.test(name)) delete childEnv[name];
    Object.assign(childEnv, {
      LIVE: "0", AI_AGENT: "", CLAUDECODE: "", GOLDEN_APP_SHARD: "1", FORCE_COLOR: "0", NO_COLOR: "1",
      TMPDIR: dir, TMP: dir, TEMP: dir,
      AGENT_HARNESS_DATA_DIR: join(dir, "data"), AGENT_HARNESS_FILES_DIR: join(dir, "files"),
      AGENT_HARNESS_TRACE_DIR: join(dir, "trace"), AGENT_HARNESS_WORKSPACES_DIR: join(dir, "workspaces"),
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(dir, "cache"),
    });
    const argv = goldenBunCommand([process.execPath, "test", "--timeout=60000", "--preload", resolve(root, "scripts/golden/AppShardPreload.ts"), ...shard.files.map((p) => `./${p}`)], false);
    const owned = spawnAppProcess(argv, root, childEnv, dir);
    const child = owned.child;
    const evidence = new AppShardEvidence(shard);
    // running -> stopping on abort/deadline/resource/output failure, exactly once.
    // stopping -> result after exit+drain or grace expiry; a stopped shard never starts a successor.
    let state: { kind: "running" } | { kind: "stopping"; reason: string } = { kind: "running" };
    let notifyStop: () => void = () => undefined;
    const stopped = new Promise<void>((done) => { notifyStop = done; });
    let drained = false;
    let cleanupFailure: string | undefined;
    let rssSamples = 0;
    budget.beginShard();
    const halt = (reason: string): void => {
      if (state.kind !== "running") return;
      state = { kind: "stopping", reason };
      notifyStop();
      try { owned.stop(); }
      catch (error) {
        cleanupFailure = `app cleanup request failed: ${String(error)}`;
        try { owned.forceStop(); } catch (error) { cleanupFailure += `; forced cleanup failed: ${String(error)}`; }
      }
    };
    const abort = (): void => halt("app shard cancelled");
    ctx.signal.addEventListener("abort", abort, { once: true });
    if (ctx.signal.aborted) abort();
    const timer = setTimeout(() => halt("app shard timeout"), APP_LIMITS.shardMs);
    const monitor = setInterval(() => { const problem = resources(); if (problem !== undefined) halt(problem); }, 1000);
    const claim = (bytes: number): void => budget.claim(bytes);
    const line = (text: string): void => {
      if (state.kind !== "running") return;
      const rss = /^GOLDEN_APP_RSS (\d+)$/.exec(text);
      if (rss) {
        rssSamples++;
        const problem = resources(Number(rss[1]));
        if (problem !== undefined) halt(problem);
        return;
      }
      evidence.line(text);
      ctx.log(text);
    };
    const pumps = [child.stdout, child.stderr].map((s) => pumpAppOutput(s, claim, line, undefined, (error) => halt(String(error))));
    const exit = owned.termination.then((exit) => {
      ctx.log(`APP PROCESS ${shard.id} EXIT ${JSON.stringify(exit)}`);
      if (!appExitConfirmed(exit)) throw new Error(`app supervisor exit unconfirmed: ${JSON.stringify(exit)}`);
      return exit.exitCode ?? 128;
    });
    const done = Promise.all([exit, Promise.all(pumps)]).then(([code]) => {
      drained = true;
      owned.release();
      registry.remove(child.pid);
      return code;
    });
    registry.add(child.pid, `${ctx.id}-${shard.id}`, async () => { await forceAndConfirmAppChild(done, owned.forceStop); });
    try {
      let code = await awaitAppChild(done, stopped);
      if (code === undefined) {
        try { code = await forceAndConfirmAppChild(done, owned.forceStop); }
        catch (error) { cleanupFailure = `app forced cleanup failed: ${String(error)}`; }
      }
      const result = evidence.finish(code ?? -1);
      // TypeScript cannot see transitions in event callbacks; read through a function.
      const stopping = (): string | undefined => state.kind === "stopping" ? state.reason : undefined;
      const reason = cleanupFailure ?? stopping() ?? (rssSamples === 0 ? "missing app RSS telemetry" : result.reason);
      if (drained) resources(undefined, true);
      persistResources(reason);
      return { ...result, ...(reason === undefined ? {} : { reason }), ...(stopping() !== undefined || !drained ? { halt: true } : {}) };
    } finally {
      clearTimeout(timer); clearInterval(monitor);
      ctx.signal.removeEventListener("abort", abort);
      // Ownership lasts through pipe drain, even when the Bun root exited earlier.
      // Final cleanup uses the retained supervisor handle, never its numeric PID.
      if (!drained) ctx.log(`APP CLEANUP PENDING ${shard.id}${cleanupFailure ? `: ${cleanupFailure}` : ""}`);
    }
  };
  return runAppShards(shards, ctx, async (shard) => {
    const result = await run(shard);
    records.push({ id: shard.id, files: shard.files, result });
    writeFileSync(join(runDir, "results.json"), JSON.stringify(records, null, 2));
    return result;
  });
}
