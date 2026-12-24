import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { GitWorkingTreeChangedPayload } from "@agent-harness/event-bus";
<<<<<<< HEAD
import { CachedChangeRequestProvider, ForgeCache, ForgeError, GhCliForgeAdapter, GitPriority, GithubChangeRequestProvider, readRemotes, samePath } from "@agent-harness/plugin-projects";
import type { ForgeAdapter, IPr, IPrCheck, IPrThread, PrCurrent, PrMergeMethod, RepoRef } from "@agent-harness/plugin-projects";
=======
import { ForgeError, GhCliForgeAdapter, samePath } from "@agent-harness/plugin-projects";
import type { ForgeAdapter, IPr, IPrCheck, IPrThread, PrCurrent, PrDetail, PrMergeMethod } from "@agent-harness/plugin-projects";
>>>>>>> step/f1

import { gitRefusal, isGitRefusal, refuseWhileTurnRuns, resolveGitTarget } from "./Branches";
import type { GitTargetInput, ResolvedGitTarget } from "./Branches";
import { publishHostEvent } from "./Changes";
import type { GitHost } from "./Git";

type Base = { readonly caller: AiCaller; readonly target: GitTargetInput; readonly repo: string; readonly forge?: ForgeAdapter | undefined };
export type GitPrBase = Base;
export type GitPrNumberInput = Base & { readonly prNumber: number };
export type GitPrCreateInput = Base & { readonly title: string; readonly body: string; readonly base?: string | undefined; readonly draft?: boolean | undefined };
export type GitPrMergeInput = GitPrNumberInput & { readonly method: PrMergeMethod; readonly deleteBranch?: boolean | undefined };
export type GitPrCommentInput = GitPrNumberInput & { readonly body: string; readonly replyToThreadId?: string | undefined };
export type GitPrResolveInput = GitPrNumberInput & { readonly threadId: string; readonly resolved: boolean };
export type GitPrOk = { readonly ok: true };

export interface IForgeStackOptions {
  /** The adapter under the provider. Default: the gh CLI adapter. */
  readonly adapter?: ForgeAdapter | undefined;
  /** Clock of the cache, epoch milliseconds. */
  readonly now?: (() => number) | undefined;
  /** Called with the cache key prefix whose entries changed. The watcher step connects it to the forge event. */
  readonly publish?: ((prefix: string) => void) | undefined;
}

export interface IForgeStack {
  readonly provider: CachedChangeRequestProvider;
  readonly cache: ForgeCache;
  /** Maps a repo folder to a RepoRef: the origin (or first) remote when there is one, else the folder itself. */
  repoOf(folder: string): Promise<RepoRef>;
}

/** GhCliForgeAdapter -> GithubChangeRequestProvider -> CachedChangeRequestProvider over one ForgeCache. */
export function createForgeStack(options: IForgeStackOptions = {}): IForgeStack {
  const cache = new ForgeCache({ ...(options.now === undefined ? {} : { now: options.now }), ...(options.publish === undefined ? {} : { publish: options.publish }) });
  const provider = new CachedChangeRequestProvider(new GithubChangeRequestProvider(options.adapter ?? new GhCliForgeAdapter()), cache);
  const refs = new Map<string, Promise<RepoRef>>();
  const resolve = async (folder: string): Promise<RepoRef> => {
    try {
      const remotes = await readRemotes(folder);
      const parsed = (remotes.find((one) => one.name === "origin") ?? remotes[0])?.parsed;
      if (parsed !== null && parsed !== undefined) return { host: parsed.host, repo: `${parsed.owner}/${parsed.repo}`, dir: folder };
    } catch {
    }
    return { host: "local", repo: folder, dir: folder };
  };
  return {
    provider,
    cache,
    repoOf: (folder) => {
      let one = refs.get(folder);
      if (one === undefined) refs.set(folder, (one = resolve(folder)));
      return one;
    },
  };
}

let shared: IForgeStack | undefined;
const injected = new WeakMap<ForgeAdapter, IForgeStack>();
const stackOf = (input: Base): IForgeStack => {
  if (input.forge === undefined) return (shared ??= createForgeStack());
  let stack = injected.get(input.forge);
  if (stack === undefined) injected.set(input.forge, (stack = createForgeStack({ adapter: input.forge })));
  return stack;
};
const interactive = { priority: GitPriority.Interactive } as const;

/** Runs one call on the cached provider with the repo of the folder; ForgeError becomes git_failed. */
function viaForge<T>(input: Base, folder: string, call: (provider: CachedChangeRequestProvider, repo: RepoRef, signal: AbortSignal) => Promise<T>): Promise<T> {
  const stack = stackOf(input);
  return forged(async () => await call(stack.provider, await stack.repoOf(folder), new AbortController().signal));
}


async function open(host: GitHost, input: Base, write: boolean): Promise<{ readonly resolved: ResolvedGitTarget; readonly folder: string }> {
  const resolved = await resolveGitTarget(host, { caller: input.caller, target: input.target, write });
  const folder = resolved.folders.find((one) => samePath(one, input.repo));
  if (folder === undefined) throw gitRefusal(false, AiErrorCode.InvalidInput, "repo is not a folder of this target");
  if (write && resolved.sessionId !== null) await refuseWhileTurnRuns(host, input.caller, resolved.sessionId);
  return { resolved, folder };
}

async function forged<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isGitRefusal(error)) throw error;
    const text = error instanceof ForgeError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
    throw gitRefusal(true, AiErrorCode.GitFailed, `forge failed: ${text.split(/\r?\n/).find((line) => line.trim() !== "") ?? ""}`.trim());
  }
}

async function announce(host: GitHost, resolved: ResolvedGitTarget, repo: string): Promise<void> {
  const data: GitWorkingTreeChangedPayload = resolved.sessionId === null
    ? { repo, project_id: resolved.projectId ?? "", workspace: resolved.workspace }
    : { repo, session_id: resolved.sessionId };
  await publishHostEvent(host, EventType.GitWorkingTreeChanged, resolved.sessionId ?? resolved.projectId, { ...data });
}

export async function gitPrCurrent(host: GitHost, input: GitPrBase): Promise<PrCurrent> {
  const { folder } = await open(host, input, false);
  return await viaForge(input, folder, (p, repo, signal) => p.current(repo, signal, interactive));
}

export async function gitPrChecks(host: GitHost, input: GitPrNumberInput): Promise<{ readonly checks: readonly IPrCheck[] }> {
  const { folder } = await open(host, input, false);
  return { checks: (await viaForge(input, folder, (p, repo, signal) => p.detail(repo, input.prNumber, signal, interactive))).checks };
}

export async function gitPrDetail(host: GitHost, input: GitPrNumberInput): Promise<PrDetail> {
  const { folder } = await open(host, input, false);
  return await forged(() => forgeOf(input).prDetail(folder, input.prNumber));
}

export async function gitPrComments(host: GitHost, input: GitPrNumberInput): Promise<{ readonly threads: readonly IPrThread[] }> {
  const { folder } = await open(host, input, false);
  return { threads: (await viaForge(input, folder, (p, repo, signal) => p.detail(repo, input.prNumber, signal, interactive))).threads };
}

export async function gitPrCreate(host: GitHost, input: GitPrCreateInput): Promise<IPr> {
  const { resolved, folder } = await open(host, input, true);
  const pr = await viaForge(input, folder, (p, repo, signal) => p.create(repo, { title: input.title, body: input.body, ...(input.base === undefined ? {} : { base: input.base }), ...(input.draft === undefined ? {} : { draft: input.draft }) }, signal));
  await announce(host, resolved, folder);
  return pr;
}

export async function gitPrUpdateBranch(host: GitHost, input: GitPrNumberInput): Promise<GitPrOk> {
  const { resolved, folder } = await open(host, input, true);
  await viaForge(input, folder, (p, repo, signal) => p.updateBranch(repo, input.prNumber, signal));
  await announce(host, resolved, folder);
  return { ok: true };
}

export async function gitPrMerge(host: GitHost, input: GitPrMergeInput): Promise<GitPrOk> {
  const { resolved, folder } = await open(host, input, true);
  await viaForge(input, folder, (p, repo, signal) => p.merge(repo, { number: input.prNumber, method: input.method, ...(input.deleteBranch === undefined ? {} : { deleteBranch: input.deleteBranch }) }, signal));
  await announce(host, resolved, folder);
  return { ok: true };
}

export async function gitPrComment(host: GitHost, input: GitPrCommentInput): Promise<GitPrOk> {
  const { folder } = await open(host, input, true);
  await viaForge(input, folder, (p, repo, signal) => p.postComment(repo, { number: input.prNumber, body: input.body, ...(input.replyToThreadId === undefined ? {} : { replyToThreadId: input.replyToThreadId }) }, signal));
  return { ok: true };
}

export async function gitPrResolveThread(host: GitHost, input: GitPrResolveInput): Promise<GitPrOk> {
  const { folder } = await open(host, input, true);
  await viaForge(input, folder, (p, repo, signal) => p.resolveThread(repo, input.threadId, input.resolved, signal));
  return { ok: true };
}
