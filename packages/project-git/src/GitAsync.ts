import { Semaphore } from "@agent-harness/core/Async";
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog, hostLogSpan } from "@agent-harness/core/HostLog";
import { assertLeaseFree } from "@agent-harness/core/LeaseGuard";
import { killProcessTree } from "@agent-harness/core/ProcessTree";

import { GIT_OUTPUT_LIMIT_BYTES, GitError, GitErrorCode, gitChildEnvironment, gitResolver, resolveGit } from "./Git";
import type { IGitOptions } from "./Git";
import { gitRepositoryKey } from "./GitDirectory";
import { GIT_BUDGETS, GitClass, GitPriority, GitQueueFull, GitScheduler, classifyGit } from "./GitScheduler";

export const GIT_ASYNC_TIMEOUT_MS = 20_000;
/** The slots of the general class; network and checkout calls have their own budgets (see GitScheduler). */
export const GIT_CONCURRENCY = GIT_BUDGETS.general;

export const GIT_SNAPSHOT_QUEUE_TIMEOUT_MS = 30_000;

export const GitLane = { Default: "default", Snapshot: "snapshot" } as const;
export type GitLane = (typeof GitLane)[keyof typeof GitLane];

export interface IGitAsyncOptions extends IGitOptions {
  readonly stdin?: string;
  readonly lane?: GitLane;
  readonly queueTimeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Who waits for the answer. Default Normal. Background work may be dropped when the queue is full. */
  readonly priority?: GitPriority;
}

export type GitRunnerLike = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => string | Promise<string>;

/** Wraps a runner so every call carries a priority; the args and the cwd pass through unchanged. */
export function withPriority(run: GitRunnerLike, priority: GitPriority): GitRunnerLike {
  return (args, cwd, options) => run(args, cwd, { ...options, priority });
}

export type AsyncGitRunner = (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => Promise<string>;

const scheduler = new GitScheduler();
/** Sets the budget of the general class (tests). */
export function setGitConcurrency(limit: number): void {
  scheduler.setBudgets({ general: limit });
}
export function setGitBudgets(budgets: Partial<Record<GitClass, number>>): void {
  scheduler.setBudgets(budgets);
}

const snapshotLimiter = new Semaphore(1);
export function setGitLaneConcurrency(limit: number): void {
  snapshotLimiter.setLimit(limit);
}

/** Admission for a forge (gh) child: the same scheduler, the forge class. Resolves with a `release` function. */
export function scheduleForge(request: { readonly priority: GitPriority; readonly write: boolean }, signal?: AbortSignal): Promise<() => void> {
  return scheduler.schedule({ cls: GitClass.Forge, priority: request.priority, write: request.write }, signal);
}

/** The number of forge calls that wait. */
export function forgeQueueDepth(): number {
  return scheduler.depth(GitClass.Forge);
}

registerCounter(CounterName.GitQueueDepth, () => scheduler.depth() - forgeQueueDepth() + snapshotLimiter.queued);
registerCounter(CounterName.ForgeQueueDepth, forgeQueueDepth);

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

const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set(["status", "rev-parse", "rev-list", "log", "diff", "show", "for-each-ref", "ls-files", "ls-tree", "show-ref", "merge-base", "cat-file", "check-ignore", "name-rev", "describe", "diff-tree", "diff-index"]);
const CONFIG_READS = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l"]);

/** True when the git command only reads the repository. Unknown commands count as writes. */
export function isReadOnlyGit(args: readonly string[]): boolean {
  let at = 0;
  while (args[at] === "-c" || args[at] === "--literal-pathspecs" || args[at] === "--no-optional-locks") at += args[at] === "-c" ? 2 : 1;
  const command = args[at];
  if (command === undefined) return false;
  const rest = args.slice(at + 1);
  if (READ_ONLY_COMMANDS.has(command)) return true;
  if (command === "config") return rest.some((arg) => CONFIG_READS.has(arg));
  if (command === "worktree") return rest[0] === "list";
  if (command === "branch") return rest.some((arg) => arg === "--list" || arg === "--show-current" || arg.startsWith("--format"));
  if (command === "symbolic-ref") return rest.filter((arg) => !arg.startsWith("-")).length <= 1;
  return false;
}

type Started = {
  /** Settles when the caller has its answer: the output, or a timeout, abort or failure at once. */
  readonly result: Promise<string>;
  /** Settles when the child has really exited and its output is drained. The queue slot is held until then. */
  readonly exited: Promise<void>;
};

function start(args: readonly string[], cwd: string | undefined, options: IGitAsyncOptions | undefined): Started {
  const exe = gitResolver()();
  const notFound = (why: string): GitError => new GitError(`git ${args[0] ?? ""} failed: git not found (${why})`, [...args], false, GitErrorCode.NotFound);
  if (exe === null) throw notFound("it is not on PATH or in the usual folders");
  if (options?.signal?.aborted === true) throw new GitError(`git ${args[0] ?? ""} failed: aborted`, [...args]);
  assertLeaseFree(`git ${args[0] ?? ""}`);
  let proc: Pick<Bun.Subprocess<"ignore", "pipe", "pipe">, "stdout" | "stderr" | "exited" | "kill" | "pid">;
  try {
    proc = Bun.spawn([exe, "-c", "core.longpaths=true", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      stdin: options?.stdin === undefined ? "ignore" : Buffer.from(options.stdin),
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
  let answer: (outcome: { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: GitError }) => void = () => undefined;
  const result = new Promise<string>((resolve, reject) => {
    answer = (outcome) => (outcome.ok ? resolve(outcome.value) : reject(outcome.error));
  });
  const failure = (err: string, why: string): GitError => new GitError(`git ${args[0] ?? ""} failed: ${err.trim().slice(0, 300) || why}`, [...args], stopped === "timeout");
  const stop = (why: "timeout" | "abort" | "overflow"): void => {
    if (stopped !== undefined) return;
    stopped = why;
    answer({ ok: false, error: failure("", why === "timeout" ? "timed out" : why === "abort" ? "aborted" : "output too large") });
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
  const exited = (async (): Promise<void> => {
    try {
      const [out, err] = await Promise.all([
        drain(proc.stdout, GIT_OUTPUT_LIMIT_BYTES, () => stop("overflow")),
        drain(proc.stderr, 1024 * 1024, () => undefined),
      ]);
      const code = await proc.exited;
      if (stopped === undefined && code !== 0) answer({ ok: false, error: failure(err, `exit ${code}`) });
      else answer({ ok: true, value: options?.raw === true ? out : out.trim() });
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
    }
  })();
  return { result, exited };
}

/** Identical read-only calls that are in flight at the same time share one child. */
const sharedReads = new Map<string, Promise<string>>();

const readKeyOf = (args: readonly string[], cwd: string | undefined, options: IGitAsyncOptions | undefined): string =>
  JSON.stringify([args, options?.stdin ?? null, cwd ?? null, options?.lane ?? GitLane.Default, options?.raw === true, options?.timeoutMs ?? null, options?.queueTimeoutMs ?? null, options?.environment ?? null, options?.priority ?? GitPriority.Normal]);

export const runGitAsync: AsyncGitRunner = async (args, cwd, options) => {
  const readOnly = options?.readOnly ?? isReadOnlyGit(args);
  if (!readOnly || options?.signal !== undefined) return await runQueued(args, cwd, readOnly ? { ...options, readOnly } : options);
  const key = readKeyOf(args, cwd, options);
  const running = sharedReads.get(key);
  if (running !== undefined) return await running;
  const call = runQueued(args, cwd, { ...options, readOnly });
  sharedReads.set(key, call);
  const forget = (): void => {
    if (sharedReads.get(key) === call) sharedReads.delete(key);
  };
  call.then(forget, forget);
  return await call;
};

async function runQueued(args: readonly string[], cwd: string | undefined, options: IGitAsyncOptions | undefined): Promise<string> {
  const lane = options?.lane ?? GitLane.Default;
  const write = !(options?.readOnly ?? isReadOnlyGit(args));
  const queueTimeoutMs = options?.queueTimeoutMs ?? (lane === GitLane.Snapshot ? GIT_SNAPSHOT_QUEUE_TIMEOUT_MS : undefined);
  const queuedAt = performance.now();
  const snapshot = lane === GitLane.Snapshot;
  const queuedBehind = snapshot ? snapshotLimiter.queued : scheduler.depth();
  const cancel = new AbortController();
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let answer: (outcome: { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: unknown }) => void = () => undefined;
  const result = new Promise<string>((resolve, reject) => {
    answer = (outcome) => (outcome.ok ? resolve(outcome.value) : reject(outcome.error));
  });
  const onAbortQueued = (): void => {
    abandoned = true;
    cancel.abort();
    answer({ ok: false, error: new GitError(`git ${args[0] ?? ""} failed: aborted`, [...args]) });
  };
  options?.signal?.addEventListener("abort", onAbortQueued, { once: true });
  const work = async (): Promise<void> => {
    options?.signal?.removeEventListener("abort", onAbortQueued);
    if (abandoned) return;
    if (timer !== undefined) clearTimeout(timer);
    const waited = Math.round(performance.now() - queuedAt);
    if (waited >= HostLogThresholdMs.SlowGit) {
      hostLog(HostLogLevel.Warn, HostLogKind.GitQueue, { op: args[0], lane, waitMs: waited, queued: queuedBehind });
    }
    const end = hostLogSpan(HostLogKind.GitCall, { op: args[0], lane, cwd }, HostLogThresholdMs.SlowGit);
    try {
      const started = start(args, cwd, options);
      started.result.then((value) => answer({ ok: true, value }), (error: unknown) => answer({ ok: false, error }));
      await started.exited;
    } catch (error) {
      answer({ ok: false, error });
    } finally {
      end();
    }
  };
  if (options?.signal?.aborted) onAbortQueued();
  const schedule = async () => {
    const repository = await gitRepositoryKey(cwd ?? process.cwd());
    const release = await scheduler.schedule({
      cls: classifyGit(args), priority: options?.priority ?? GitPriority.Normal, write, repository,
    }, cancel.signal);
    try {
      await work();
    } finally {
      release();
    }
  };
  // Private snapshot repositories have their own budget. A snapshot read of
  // the working checkout still needs protection from index replacement.
  const held = snapshot ? snapshotLimiter.run(args[0] === "ls-files" ? schedule : work) : schedule();
  held.catch((error: unknown) => {
    if (error instanceof GitQueueFull) answer({ ok: false, error: new GitError(`git ${args[0] ?? ""} failed: ${error.message}`, [...args], false, GitErrorCode.QueueFull) });
    else if (!abandoned) answer({ ok: false, error });
  });
  if (queueTimeoutMs !== undefined) {
    timer = setTimeout(() => {
      abandoned = true;
      cancel.abort();
      hostLog(HostLogLevel.Warn, HostLogKind.GitQueue, { op: args[0], lane, waitMs: queueTimeoutMs, queued: queuedBehind, timedOut: true });
      answer({ ok: false, error: new GitError(`git ${args[0] ?? ""} failed: timed out in the ${lane} queue`, [...args], true) });
    }, queueTimeoutMs);
  }
  try {
    return await result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onAbortQueued);
  }
}
