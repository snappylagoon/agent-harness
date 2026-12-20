import { Semaphore } from "@agent-harness/core/Async";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog, hostLogSpan } from "@agent-harness/core/HostLog";
import { killProcessTree } from "@agent-harness/core/ProcessTree";

import { GIT_OUTPUT_LIMIT_BYTES, GitError, GitErrorCode, gitChildEnvironment, gitResolver, resolveGit } from "./Git";
import type { IGitOptions } from "./Git";

export const GIT_ASYNC_TIMEOUT_MS = 20_000;
export const GIT_CONCURRENCY = 3;

export const GIT_SNAPSHOT_QUEUE_TIMEOUT_MS = 30_000;

export const GitLane = { Default: "default", Snapshot: "snapshot" } as const;
export type GitLane = (typeof GitLane)[keyof typeof GitLane];

export interface IGitAsyncOptions extends IGitOptions {
  readonly lane?: GitLane;
  readonly queueTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export type GitRunnerLike = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => string | Promise<string>;

export type AsyncGitRunner = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => Promise<string>;

const limiter = new Semaphore(GIT_CONCURRENCY);
export function setGitConcurrency(limit: number): void {
  limiter.setLimit(limit);
}

const snapshotLimiter = new Semaphore(1);
export function setGitLaneConcurrency(limit: number): void {
  snapshotLimiter.setLimit(limit);
}

async function drain(stream: ReadableStream<Uint8Array> | undefined, limit: number, onOverflow: () => void): Promise<string> {
  if (stream === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        onOverflow();
        break;
      }
      chunks.push(value);
    }
  } catch {
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function execute(args: readonly string[], cwd: string | undefined, options: IGitAsyncOptions | undefined): Promise<string> {
  const exe = gitResolver()();
  const notFound = (why: string): GitError => new GitError(`git ${args[0] ?? ""} failed: git not found (${why})`, [...args], false, GitErrorCode.NotFound);
  if (exe === null) throw notFound("it is not on PATH or in the usual folders");
  if (options?.signal?.aborted === true) throw new GitError(`git ${args[0] ?? ""} failed: aborted`, [...args]);
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = Bun.spawn([exe, "-c", "core.longpaths=true", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: gitChildEnvironment(options, exe),
      windowsHide: true,
    });
  } catch (error) {
    if (/Executable not found|ENOENT/i.test(String(error))) {
      resolveGit(true);
      throw notFound(exe);
    }
    throw error;
  }
  let stopped: "timeout" | "abort" | "overflow" | undefined;
  const stop = (why: "timeout" | "abort" | "overflow"): void => {
    if (stopped !== undefined) return;
    stopped = why;
    void killProcessTree(proc.pid).then(() => {
      try {
        proc.kill();
      } catch {
      }
    });
  };
  const timer = setTimeout(() => stop("timeout"), options?.timeoutMs ?? GIT_ASYNC_TIMEOUT_MS);
  const onAbort = (): void => stop("abort");
  options?.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [out, err] = await Promise.all([
      drain(proc.stdout, GIT_OUTPUT_LIMIT_BYTES, () => stop("overflow")),
      drain(proc.stderr, 1024 * 1024, () => undefined),
    ]);
    const code = await proc.exited;
    if (stopped !== undefined || code !== 0) {
      const text = err.trim().slice(0, 300);
      const why = stopped === "timeout" ? "timed out" : stopped === "abort" ? "aborted" : stopped === "overflow" ? "output too large" : `exit ${code}`;
      throw new GitError(`git ${args[0] ?? ""} failed: ${text || why}`, [...args], stopped === "timeout");
    }
    return options?.raw === true ? out : out.trim();
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onAbort);
  }
}

export const runGitAsync: AsyncGitRunner = async (args, cwd, options) => {
  const lane = options?.lane ?? GitLane.Default;
  const gate = lane === GitLane.Snapshot ? snapshotLimiter : limiter;
  const queueTimeoutMs = options?.queueTimeoutMs ?? (lane === GitLane.Snapshot ? GIT_SNAPSHOT_QUEUE_TIMEOUT_MS : undefined);
  const queuedAt = performance.now();
  const queuedBehind = gate.queued;
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const call = gate.run(async () => {
    if (abandoned) return "";
    if (timer !== undefined) clearTimeout(timer);
    const waited = Math.round(performance.now() - queuedAt);
    if (waited >= HostLogThresholdMs.SlowGit) {
      hostLog(HostLogLevel.Warn, HostLogKind.GitQueue, { op: args[0], lane, waitMs: waited, queued: queuedBehind });
    }
    const end = hostLogSpan(HostLogKind.GitCall, { op: args[0], lane, cwd }, HostLogThresholdMs.SlowGit);
    try {
      return await execute(args, cwd, options);
    } finally {
      end();
    }
  });
  if (queueTimeoutMs === undefined) return await call;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abandoned = true;
      hostLog(HostLogLevel.Warn, HostLogKind.GitQueue, { op: args[0], lane, waitMs: queueTimeoutMs, queued: queuedBehind, timedOut: true });
      reject(new GitError(`git ${args[0] ?? ""} failed: timed out in the ${lane} queue`, [...args], true));
    }, queueTimeoutMs);
  });
  try {
    return await Promise.race([call, expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};
