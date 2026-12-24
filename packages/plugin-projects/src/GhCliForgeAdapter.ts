import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { ForgeError, ForgeErrorCode, ForgeUnavailableReason } from "./ForgeAdapter";
import type { ForgeAdapter, IForgeCallOptions, ICreatePr, IMergePr, IPostComment, IPr, IPrCheck, IPrCounts, IPrThread, PrCurrent } from "./ForgeAdapter";
import { GITHUB_CAPABILITIES } from "./ProviderTypes";
import { runGitAsync, scheduleForge } from "./GitAsync";
import { GitPriority, GitQueueFull, GitScheduleAborted } from "./GitScheduler";
import type { GitRunnerLike } from "./GitAsync";
import { countsOf, parseChecks, parseJson, parsePr, parseThreads } from "./GhForgeParse";
import { readRemotes } from "./Remotes";
import type { IRemote } from "./Remotes";
import { NO_PROMPT_ENV, userEnvironment } from "./UserEnv";
import { ForgeId } from "@agent-harness/core";

export const GH_READ_TIMEOUT_MS = 20_000;
export const GH_WRITE_TIMEOUT_MS = 60_000;
export const GH_PUSH_TIMEOUT_MS = 120_000;
const GH_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024;

export interface IGhRunOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  /** Aborts the child (and its process tree) when it fires. */
  readonly signal?: AbortSignal;
}

export interface IGhRunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
  /** True when the signal killed the child. */
  readonly aborted?: true;
}

/** Runs `exe` with an argument array. Never a shell string. */
export type GhRunner = (exe: string, args: readonly string[], options: IGhRunOptions) => Promise<IGhRunResult>;

export interface IGhCliOptions {
  readonly run?: GhRunner;
  readonly git?: GitRunnerLike;
  readonly remotes?: (repo: string) => readonly IRemote[] | Promise<readonly IRemote[]>;
  readonly env?: () => Record<string, string>;
  readonly exists?: (path: string) => boolean;
  readonly platform?: NodeJS.Platform;
  /** The admission call for every gh child; tests inject a small scheduler. */
  readonly schedule?: typeof scheduleForge;
}

type ChildLike = Pick<ReturnType<typeof spawn>, "pid" | "kill">;
type TreeSpawn = (exe: string, args: string[], options: { windowsHide: boolean; shell: false; stdio: "ignore" }) => { on?: (event: "error", listener: () => void) => unknown; unref?: () => void };

/**
 * Kills a child and everything it started. On Windows: `taskkill /pid <pid> /T /F`.
 * Elsewhere the child leads its own process group (spawned detached), so the group gets SIGKILL; a failure falls back to `child.kill()`.
 * Errors are swallowed: the child may already be gone.
 */
export function killProcessTree(child: ChildLike, platform: NodeJS.Platform = process.platform, run: TreeSpawn = spawn as unknown as TreeSpawn, kill: (pid: number, signal: NodeJS.Signals) => unknown = process.kill): void {
  const pid = child.pid;
  try {
    if (pid === undefined) {
      child.kill();
      return;
    }
    if (platform === "win32") {
      const killer = run("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, shell: false, stdio: "ignore" });
      killer.on?.("error", () => undefined);
      killer.unref?.();
      return;
    }
    kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill();
    } catch {
    }
  }
}

export const defaultGhRunner: GhRunner = (exe, args, options) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    const signal = options.signal;
    const finish = (code: number | null, extra = ""): void => resolve({ code, stdout, stderr: stderr + extra, timedOut, ...(aborted ? { aborted: true as const } : {}) });
    if (signal?.aborted === true) {
      aborted = true;
      finish(null);
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, [...args], { cwd: options.cwd, env: { ...options.env }, windowsHide: true, shell: false, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      finish(null, String(error));
      return;
    }
    const onAbort = (): void => {
      aborted = true;
      killProcessTree(child);
    };
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, options.timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const take = (current: string, chunk: Buffer): string => (current.length > GH_OUTPUT_LIMIT_BYTES ? current : current + chunk.toString("utf8"));
    child.stdout?.on("data", (chunk: Buffer) => (stdout = take(stdout, chunk)));
    child.stderr?.on("data", (chunk: Buffer) => (stderr = take(stderr, chunk)));
    child.on("error", (error) => {
      done();
      finish(null, String(error));
    });
    child.on("close", (code) => {
      done();
      finish(code);
    });
  });

const envValue = (env: Readonly<Record<string, string>>, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  return Object.entries(env).find(([key, value]) => key.toLowerCase() === wanted && value !== "")?.[1];
};

/** The places `gh` can live, in search order: PATH of the user environment, then the usual install folders. */
export function ghCandidates(env: Readonly<Record<string, string>>, platform: NodeJS.Platform = process.platform): string[] {
  const file = platform === "win32" ? "gh.exe" : "gh";
  const onPath = (envValue(env, "Path") ?? "").split(platform === "win32" ? ";" : ":").filter((dir) => dir !== "").map((dir) => join(dir, file));
  const programFiles = envValue(env, "ProgramFiles");
  const localAppData = envValue(env, "LOCALAPPDATA");
  return [
    ...onPath,
    ...(programFiles === undefined ? [] : [join(programFiles, "GitHub CLI", "gh.exe")]),
    ...(localAppData === undefined ? [] : [join(localAppData, "Programs", "GitHub CLI", "gh.exe")]),
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
  ];
}

export function locateGh(env: Readonly<Record<string, string>>, exists: (path: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform): string | null {
  return ghCandidates(env, platform).find((path) => exists(path)) ?? null;
}

const AUTH_FAILURE = /gh auth login|not logged in|authentication (?:required|failed)|requires authentication|http 401|bad credentials|GH_TOKEN|no oauth token/i;
const NO_CHECKS = /no checks reported/i;
const NO_PR = /no pull requests? found|could not find any pull request/i;

interface IContext {
  readonly repo: string;
  readonly exe: string;
  readonly remote: IRemote;
  readonly slug: string;
  readonly host: string;
}

interface IGhCall {
  readonly write: boolean;
  readonly priority: GitPriority;
  readonly signal?: AbortSignal;
}

const withSignal = (opts: IForgeCallOptions | undefined): { signal?: AbortSignal } => (opts?.signal === undefined ? {} : { signal: opts.signal });
/** Reads queue at Normal priority; a write is Interactive (a person clicked) and is never dropped by the queue cap. */
const readCall = (opts?: IForgeCallOptions): IGhCall => ({ write: false, priority: opts?.priority ?? GitPriority.Normal, ...withSignal(opts) });
const writeCall = (opts?: IForgeCallOptions): IGhCall => ({ write: true, priority: opts?.priority ?? GitPriority.Interactive, ...withSignal(opts) });

/** Maps a failed gh run to a ForgeError (timed_out, auth_required or cli_failed). */
export const ghFailure = (args: readonly string[], result: IGhRunResult): ForgeError =>
  result.timedOut === true
    ? new ForgeError(ForgeErrorCode.TimedOut, `gh ${args[0] ?? ""} timed out`)
    : new ForgeError(AUTH_FAILURE.test(result.stderr) ? ForgeErrorCode.AuthRequired : ForgeErrorCode.CliFailed, `gh ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim() || `exit ${String(result.code)}`}`);

const REVIEW_THREAD_FIELDS = "id isResolved isOutdated path line comments(first:100){nodes{id body createdAt updatedAt url author{login avatarUrl __typename} reactionGroups{content reactors{totalCount}}}}";
const ISSUE_COMMENT_FIELDS = "id body createdAt updatedAt url author{login avatarUrl __typename} reactionGroups{content reactors{totalCount}}";
export const COMMENTS_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{${REVIEW_THREAD_FIELDS}}} comments(first:100){nodes{${ISSUE_COMMENT_FIELDS}}}}}}`;
export const RESOLVE_MUTATION = "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}";
export const UNRESOLVE_MUTATION = "mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}";
export const REPLY_MUTATION = "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}";
const PR_FIELDS = "number,title,url,state,isDraft,author,headRefName,baseRefName,updatedAt,closingIssuesReferences,mergeable,mergeStateStatus,reviewDecision";
const CHECK_FIELDS = "name,state,bucket,link,startedAt,completedAt,workflow";
const NO_COUNTS: IPrCounts = { passing: 0, failing: 0, pending: 0, unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 };

/** Pull requests through the locally authenticated `gh` CLI. */
export class GhCliForgeAdapter implements ForgeAdapter {
  readonly capabilities = GITHUB_CAPABILITIES;
  private readonly run: GhRunner;
  private readonly git: GitRunnerLike;
  private readonly remotes: (repo: string) => readonly IRemote[] | Promise<readonly IRemote[]>;
  private readonly env: () => Record<string, string>;
  private readonly exists: (path: string) => boolean;
  private readonly platform: NodeJS.Platform;
  private readonly schedule: typeof scheduleForge;

  constructor(options: IGhCliOptions = {}) {
    this.run = options.run ?? defaultGhRunner;
    this.git = options.git ?? runGitAsync;
    this.remotes = options.remotes ?? ((repo) => readRemotes(repo));
    this.env = options.env ?? (() => userEnvironment());
    this.exists = options.exists ?? existsSync;
    this.platform = options.platform ?? process.platform;
    this.schedule = options.schedule ?? scheduleForge;
  }

  async currentPr(repo: string, opts?: IForgeCallOptions): Promise<PrCurrent> {
    const call = readCall(opts);
    try {
      const ctx = await this.context(repo);
      const branch = await this.branchOf(repo);
      const text = await this.gh(ctx, ["pr", "view", branch, ...this.target(ctx), "--json", PR_FIELDS], GH_READ_TIMEOUT_MS, call, NO_PR);
      if (text === null) return { status: "none", branch, defaultBranch: await this.defaultBranch(ctx, call), remote: ctx.remote.name };
      const number = (parseJson(text, "pull request") as { number?: number } | null)?.number ?? 0;
      const [checks, threads] = await Promise.all([this.softly(this.listChecks(repo, number, opts)), this.softly(this.listComments(repo, number, opts))]);
      return { status: "ok", pr: parsePr(text, checks === null && threads === null ? NO_COUNTS : countsOf(checks ?? [], threads ?? [])) };
    } catch (error) {
      const reason = unavailableReason(error);
      if (reason === null) throw error;
      return { status: "unavailable", reason, detail: (error as Error).message };
    }
  }

  async listChecks(repo: string, number: number, opts?: IForgeCallOptions): Promise<readonly IPrCheck[]> {
    const ctx = await this.context(repo);
    const text = await this.gh(ctx, ["pr", "checks", String(number), ...this.target(ctx), "--json", CHECK_FIELDS], GH_READ_TIMEOUT_MS, readCall(opts), NO_CHECKS, true);
    return text === null ? [] : parseChecks(text);
  }

  async listComments(repo: string, number: number, opts?: IForgeCallOptions): Promise<readonly IPrThread[]> {
    const ctx = await this.context(repo);
    const text = await this.gh(ctx, this.graphql(ctx, COMMENTS_QUERY, { owner: ctx.remote.parsed?.owner ?? "", name: ctx.remote.parsed?.repo ?? "" }, { number: String(number) }), GH_READ_TIMEOUT_MS, readCall(opts));
    return parseThreads(text ?? "");
  }

  async createPr(repo: string, input: ICreatePr, opts?: IForgeCallOptions): Promise<IPr> {
    const ctx = await this.context(repo);
    const branch = await this.branchOf(repo);
    await this.pushIfNeeded(ctx, branch);
    const args = ["pr", "create", ...this.target(ctx), "--head", branch, "--title", input.title, "--body", input.body];
    if (input.base !== undefined && input.base !== "") args.push("--base", input.base);
    if (input.draft === true) args.push("--draft");
    await this.gh(ctx, args, GH_WRITE_TIMEOUT_MS, writeCall(opts));
    const current = await this.currentPr(repo, opts);
    if (current.status !== "ok") throw new ForgeError(ForgeErrorCode.BadOutput, "the pull request was created but could not be read back");
    return current.pr;
  }

  async updateBranch(repo: string, number: number, opts?: IForgeCallOptions): Promise<void> {
    const ctx = await this.context(repo);
    await this.gh(ctx, ["pr", "update-branch", String(number), ...this.target(ctx)], GH_WRITE_TIMEOUT_MS, writeCall(opts));
  }

  async mergePr(repo: string, input: IMergePr, opts?: IForgeCallOptions): Promise<void> {
    const ctx = await this.context(repo);
    const args = ["pr", "merge", String(input.number), `--${input.method}`, ...this.target(ctx)];
    if (input.deleteBranch === true) args.push("--delete-branch");
    await this.gh(ctx, args, GH_WRITE_TIMEOUT_MS, writeCall(opts));
  }

  async postComment(repo: string, input: IPostComment, opts?: IForgeCallOptions): Promise<void> {
    const ctx = await this.context(repo);
    if (input.replyToThreadId !== undefined) {
      await this.gh(ctx, this.graphql(ctx, REPLY_MUTATION, {}, {}, { id: input.replyToThreadId, body: input.body }), GH_WRITE_TIMEOUT_MS, writeCall(opts));
      return;
    }
    await this.gh(ctx, ["pr", "comment", String(input.number), ...this.target(ctx), "--body", input.body], GH_WRITE_TIMEOUT_MS, writeCall(opts));
  }

  async resolveThread(repo: string, threadId: string, resolved: boolean, opts?: IForgeCallOptions): Promise<void> {
    const ctx = await this.context(repo);
    await this.gh(ctx, this.graphql(ctx, resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, {}, {}, { id: threadId }), GH_WRITE_TIMEOUT_MS, writeCall(opts));
  }

  private async context(repo: string): Promise<IContext> {
    const remote = (await this.remotes(repo))[0];
    if (remote === undefined) throw new ForgeError(ForgeErrorCode.NoRemote, "this repository has no remote");
    const parsed = remote.parsed;
    if (parsed === null || parsed.forge !== ForgeId.Github) throw new ForgeError(ForgeErrorCode.UnsupportedForge, `${parsed?.host ?? remote.url} is not a GitHub host`);
    const exe = locateGh(this.env(), this.exists, this.platform);
    if (exe === null) throw new ForgeError(ForgeErrorCode.CliMissing, "the GitHub CLI (gh) was not found");
    return { repo, exe, remote, slug: `${parsed.owner}/${parsed.repo}`, host: parsed.host };
  }

  private target(ctx: IContext): string[] {
    return ["--repo", ctx.host === "github.com" ? ctx.slug : `${ctx.host}/${ctx.slug}`];
  }

  /** `gh api graphql` with string (-f), typed (-F) and extra string variables. */
  private graphql(ctx: IContext, query: string, strings: Record<string, string>, typed: Record<string, string>, more: Record<string, string> = {}): string[] {
    const args = ["api", "graphql", ...(ctx.host === "github.com" ? [] : ["--hostname", ctx.host]), "-f", `query=${query}`];
    for (const [name, value] of Object.entries({ ...strings, ...more })) args.push("-f", `${name}=${value}`);
    for (const [name, value] of Object.entries(typed)) args.push("-F", `${name}=${value}`);
    return args;
  }

  /**
   * Runs gh. Returns null when stderr matches `soft` (an expected "nothing there" answer).
   * With `keepStdout`, a non-zero exit that still printed JSON counts as success (`gh pr checks` exits 8 while checks are pending).
   */
  private async gh(ctx: IContext, args: readonly string[], timeoutMs: number, call: IGhCall, soft?: RegExp, keepStdout = false): Promise<string | null> {
    const env = { ...this.env(), ...NO_PROMPT_ENV };
    const release = await this.admit(call);
    let result: IGhRunResult;
    try {
      result = await this.run(ctx.exe, args, { cwd: ctx.repo, env, timeoutMs, ...(call.signal === undefined ? {} : { signal: call.signal }) });
    } catch (error) {
      if (call.signal?.aborted === true) throw new ForgeError(ForgeErrorCode.Aborted, `gh ${args[0] ?? ""} was aborted`);
      throw error;
    } finally {
      release();
    }
    if (result.aborted === true) throw new ForgeError(ForgeErrorCode.Aborted, `gh ${args[0] ?? ""} was aborted`);
    if (result.code === 0 || (keepStdout && result.timedOut !== true && result.stdout.trim().startsWith("["))) return result.stdout;
    if (soft?.test(result.stderr)) return null;
    throw ghFailure(args, result);
  }

  private admit(call: IGhCall): Promise<() => void> {
    return admitForgeCall(this.schedule, { priority: call.priority, write: call.write }, call.signal);
  }

  private async softly<T>(work: Promise<T>): Promise<T | null> {
    try {
      return await work;
    } catch (error) {
      if (error instanceof ForgeError) return null;
      throw error;
    }
  }

  private async branchOf(repo: string): Promise<string> {
    try {
      const name = String(await this.git(["symbolic-ref", "--short", "-q", "HEAD"], repo, { timeoutMs: GH_READ_TIMEOUT_MS })).trim();
      if (name !== "") return name;
    } catch {
    }
    throw new ForgeError(ForgeErrorCode.NoBranch, "HEAD is detached: no branch to use");
  }

  private async defaultBranch(ctx: IContext, call: IGhCall): Promise<string> {
    try {
      const text = await this.gh(ctx, ["repo", "view", ctx.slug, "--json", "defaultBranchRef"], GH_READ_TIMEOUT_MS, call);
      const name = (parseJson(text ?? "", "repository") as { defaultBranchRef?: { name?: unknown } } | null)?.defaultBranchRef?.name;
      if (typeof name === "string" && name !== "") return name;
    } catch {
    }
    return this.localDefaultBranch(ctx);
  }

  /** The default branch from the local `refs/remotes/<remote>/HEAD`, when `gh repo view` gives none. */
  private async localDefaultBranch(ctx: IContext): Promise<string> {
    try {
      const ref = String(await this.git(["symbolic-ref", "--short", "-q", `refs/remotes/${ctx.remote.name}/HEAD`], ctx.repo, { timeoutMs: GH_READ_TIMEOUT_MS })).trim();
      const prefix = `${ctx.remote.name}/`;
      return ref.startsWith(prefix) ? ref.slice(prefix.length) : "";
    } catch {
      return "";
    }
  }

  private async pushIfNeeded(ctx: IContext, branch: string): Promise<void> {
    try {
      await this.git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${branch}@{upstream}`], ctx.repo, { timeoutMs: GH_READ_TIMEOUT_MS });
      return;
    } catch {
    }
    try {
      await this.git(["push", "--set-upstream", ctx.remote.name, branch], ctx.repo, { timeoutMs: GH_PUSH_TIMEOUT_MS });
    } catch (error) {
      throw new ForgeError(ForgeErrorCode.CliFailed, `git push failed: ${(error as Error).message}`);
    }
  }
}

/** Waits for a forge slot. A call aborted while it queues never spawns; a full queue refuses a background read. */
export async function admitForgeCall(schedule: typeof scheduleForge, request: { priority: GitPriority; write: boolean }, signal?: AbortSignal): Promise<() => void> {
  try {
    return await schedule(request, signal);
  } catch (error) {
    if (error instanceof GitScheduleAborted) throw new ForgeError(ForgeErrorCode.Aborted, "the call was aborted before it started");
    if (error instanceof GitQueueFull) throw new ForgeError(ForgeErrorCode.Busy, "too many forge calls are waiting; try again");
    throw error;
  }
}

export function unavailableReason(error: unknown): ForgeUnavailableReason | null {
  if (!(error instanceof ForgeError)) return null;
  const map: Partial<Record<string, ForgeUnavailableReason>> = {
    [ForgeErrorCode.NoRemote]: ForgeUnavailableReason.NoRemote,
    [ForgeErrorCode.UnsupportedForge]: ForgeUnavailableReason.UnsupportedForge,
    [ForgeErrorCode.CliMissing]: ForgeUnavailableReason.CliMissing,
    [ForgeErrorCode.AuthRequired]: ForgeUnavailableReason.AuthRequired,
  };
  return map[error.code] ?? null;
}
