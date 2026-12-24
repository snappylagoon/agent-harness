import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { ForgeError, ForgeErrorCode, ForgeUnavailableReason } from "./ForgeAdapter";
import type { ForgeAdapter, ICreatePr, IMergePr, IPostComment, IPr, IPrCheck, IPrCounts, IPrThread, PrCurrent } from "./ForgeAdapter";
import { GITHUB_CAPABILITIES } from "./ProviderTypes";
import { runGitAsync } from "./GitAsync";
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
}

export interface IGhRunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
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
}

export const defaultGhRunner: GhRunner = (exe, args, options) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const finish = (code: number | null, extra = ""): void => resolve({ code, stdout, stderr: stderr + extra, timedOut });
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, [...args], { cwd: options.cwd, env: { ...options.env }, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      finish(null, String(error));
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    const take = (current: string, chunk: Buffer): string => (current.length > GH_OUTPUT_LIMIT_BYTES ? current : current + chunk.toString("utf8"));
    child.stdout?.on("data", (chunk: Buffer) => (stdout = take(stdout, chunk)));
    child.stderr?.on("data", (chunk: Buffer) => (stderr = take(stderr, chunk)));
    child.on("error", (error) => {
      clearTimeout(timer);
      finish(null, String(error));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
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

const failure = (args: readonly string[], result: IGhRunResult): ForgeError =>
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

  constructor(options: IGhCliOptions = {}) {
    this.run = options.run ?? defaultGhRunner;
    this.git = options.git ?? runGitAsync;
    this.remotes = options.remotes ?? ((repo) => readRemotes(repo));
    this.env = options.env ?? (() => userEnvironment());
    this.exists = options.exists ?? existsSync;
    this.platform = options.platform ?? process.platform;
  }

  async currentPr(repo: string): Promise<PrCurrent> {
    try {
      const ctx = await this.context(repo);
      const branch = await this.branchOf(repo);
      const text = await this.gh(ctx, ["pr", "view", branch, ...this.target(ctx), "--json", PR_FIELDS], GH_READ_TIMEOUT_MS, NO_PR);
      if (text === null) return { status: "none", branch, defaultBranch: await this.defaultBranch(ctx), remote: ctx.remote.name };
      const number = (parseJson(text, "pull request") as { number?: number } | null)?.number ?? 0;
      const [checks, threads] = await Promise.all([this.softly(this.listChecks(repo, number)), this.softly(this.listComments(repo, number))]);
      return { status: "ok", pr: parsePr(text, checks === null && threads === null ? NO_COUNTS : countsOf(checks ?? [], threads ?? [])) };
    } catch (error) {
      const reason = unavailableReason(error);
      if (reason === null) throw error;
      return { status: "unavailable", reason, detail: (error as Error).message };
    }
  }

  async listChecks(repo: string, number: number): Promise<readonly IPrCheck[]> {
    const ctx = await this.context(repo);
    const text = await this.gh(ctx, ["pr", "checks", String(number), ...this.target(ctx), "--json", CHECK_FIELDS], GH_READ_TIMEOUT_MS, NO_CHECKS, true);
    return text === null ? [] : parseChecks(text);
  }

  async listComments(repo: string, number: number): Promise<readonly IPrThread[]> {
    const ctx = await this.context(repo);
    const text = await this.gh(ctx, this.graphql(ctx, COMMENTS_QUERY, { owner: ctx.remote.parsed?.owner ?? "", name: ctx.remote.parsed?.repo ?? "" }, { number: String(number) }), GH_READ_TIMEOUT_MS);
    return parseThreads(text ?? "");
  }

  async createPr(repo: string, input: ICreatePr): Promise<IPr> {
    const ctx = await this.context(repo);
    const branch = await this.branchOf(repo);
    await this.pushIfNeeded(ctx, branch);
    const args = ["pr", "create", ...this.target(ctx), "--head", branch, "--title", input.title, "--body", input.body];
    if (input.base !== undefined && input.base !== "") args.push("--base", input.base);
    if (input.draft === true) args.push("--draft");
    await this.gh(ctx, args, GH_WRITE_TIMEOUT_MS);
    const current = await this.currentPr(repo);
    if (current.status !== "ok") throw new ForgeError(ForgeErrorCode.BadOutput, "the pull request was created but could not be read back");
    return current.pr;
  }

  async updateBranch(repo: string, number: number): Promise<void> {
    const ctx = await this.context(repo);
    await this.gh(ctx, ["pr", "update-branch", String(number), ...this.target(ctx)], GH_WRITE_TIMEOUT_MS);
  }

  async mergePr(repo: string, input: IMergePr): Promise<void> {
    const ctx = await this.context(repo);
    const args = ["pr", "merge", String(input.number), `--${input.method}`, ...this.target(ctx)];
    if (input.deleteBranch === true) args.push("--delete-branch");
    await this.gh(ctx, args, GH_WRITE_TIMEOUT_MS);
  }

  async postComment(repo: string, input: IPostComment): Promise<void> {
    const ctx = await this.context(repo);
    if (input.replyToThreadId !== undefined) {
      await this.gh(ctx, this.graphql(ctx, REPLY_MUTATION, {}, {}, { id: input.replyToThreadId, body: input.body }), GH_WRITE_TIMEOUT_MS);
      return;
    }
    await this.gh(ctx, ["pr", "comment", String(input.number), ...this.target(ctx), "--body", input.body], GH_WRITE_TIMEOUT_MS);
  }

  async resolveThread(repo: string, threadId: string, resolved: boolean): Promise<void> {
    const ctx = await this.context(repo);
    await this.gh(ctx, this.graphql(ctx, resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, {}, {}, { id: threadId }), GH_WRITE_TIMEOUT_MS);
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
  private async gh(ctx: IContext, args: readonly string[], timeoutMs: number, soft?: RegExp, keepStdout = false): Promise<string | null> {
    const env = { ...this.env(), ...NO_PROMPT_ENV };
    const result = await this.run(ctx.exe, args, { cwd: ctx.repo, env, timeoutMs });
    if (result.code === 0 || (keepStdout && result.timedOut !== true && result.stdout.trim().startsWith("["))) return result.stdout;
    if (soft?.test(result.stderr)) return null;
    throw failure(args, result);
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

  private async defaultBranch(ctx: IContext): Promise<string> {
    try {
      const text = await this.gh(ctx, ["repo", "view", ctx.slug, "--json", "defaultBranchRef"], GH_READ_TIMEOUT_MS);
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

function unavailableReason(error: unknown): ForgeUnavailableReason | null {
  if (!(error instanceof ForgeError)) return null;
  const map: Partial<Record<string, ForgeUnavailableReason>> = {
    [ForgeErrorCode.NoRemote]: ForgeUnavailableReason.NoRemote,
    [ForgeErrorCode.UnsupportedForge]: ForgeUnavailableReason.UnsupportedForge,
    [ForgeErrorCode.CliMissing]: ForgeUnavailableReason.CliMissing,
    [ForgeErrorCode.AuthRequired]: ForgeUnavailableReason.AuthRequired,
  };
  return map[error.code] ?? null;
}
