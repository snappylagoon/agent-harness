// The async git runner: the same result shape as `runGit` (trimmed output, `GitError` on failure) without blocking the host event loop.
// Rules: at most `GIT_CONCURRENCY` git children run at once (the rest queue); a timeout or an abort kills the whole process tree;
// stdout and stderr are drained while the child runs; slow calls and queue waits go to the host log.
import { Semaphore } from "@agent-harness/core/Async";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog, hostLogSpan } from "@agent-harness/core/HostLog";
import { killProcessTree } from "@agent-harness/core/ProcessTree";

import { GIT_OUTPUT_LIMIT_BYTES, GitError, GitErrorCode, gitChildEnvironment, gitResolver, resolveGit } from "./Git";
import type { IGitOptions } from "./Git";

/** The default time limit of one async git call, in ms. */
export const GIT_ASYNC_TIMEOUT_MS = 20_000;
/** How many git children run at once by default. */
export const GIT_CONCURRENCY = 3;

export interface IGitAsyncOptions extends IGitOptions {
  /** Stops the call: the git process tree is killed and the call rejects with a `GitError`. */
  readonly signal?: AbortSignal;
}

/** A runner that may answer at once or later: a sync `GitRunner` (tests, boot) or `runGitAsync`. Callers `await` it. */
export type GitRunnerLike = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => string | Promise<string>;

/** Like `GitRunner`, but it returns a promise. */
export type AsyncGitRunner = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => Promise<string>;

const limiter = new Semaphore(GIT_CONCURRENCY);
/** Change how many git children run at once (tests, tuning). */
export function setGitConcurrency(limit: number): void {
  limiter.setLimit(limit);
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
    // the stream closed under us (the process was killed)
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
    // the tree first: killing the parent alone would orphan its children (they would keep the pipes open)
    void killProcessTree(proc.pid).then(() => {
      try {
        proc.kill();
      } catch {
        // already gone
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

/** Runs git without blocking the event loop. Same result and errors as `runGit`; also honours `signal`. */
export const runGitAsync: AsyncGitRunner = async (args, cwd, options) => {
  const queuedAt = performance.now();
  const queuedBehind = limiter.queued;
  return await limiter.run(async () => {
    const waited = Math.round(performance.now() - queuedAt);
    if (waited >= HostLogThresholdMs.SlowGit) {
      hostLog(HostLogLevel.Warn, HostLogKind.GitQueue, { op: args[0], waitMs: waited, queued: queuedBehind });
    }
    const end = hostLogSpan(HostLogKind.GitCall, { op: args[0], cwd }, HostLogThresholdMs.SlowGit);
    try {
      return await execute(args, cwd, options);
    } finally {
      end();
    }
  });
};
