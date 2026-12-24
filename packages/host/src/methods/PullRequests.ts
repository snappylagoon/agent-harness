import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { GitWorkingTreeChangedPayload } from "@agent-harness/event-bus";
import { CachedChangeRequestProvider, ForgeCache, ForgeError, GhCliForgeAdapter, GitPriority, KeyKind, forgeKey, readRemotes, samePath } from "@agent-harness/plugin-projects";
import type { ChangeRequestProvider, ForgeAdapter, IPr, IPrCheck, IPrThread, PrCurrent, PrDetail, PrMergeMethod, RepoRef } from "@agent-harness/plugin-projects";

import type { IClock } from "../taskfolders";
import { gitRefusal, isGitRefusal, refuseWhileTurnRuns, resolveGitTarget } from "./Branches";
import type { GitTargetInput, ResolvedGitTarget } from "./Branches";
import { publishHostEvent } from "./Changes";
import { forgeWatchOf, disposeForgeWatch } from "./ForgeWatchService";
import type { ForgeWatchService } from "./ForgeWatchService";
import { watchId } from "./ForgeWatcher";
import type { IForgeWatchKey, IForgeWatchRead } from "./ForgeWatcher";
import type { GitHost } from "./Git";

type Base = { readonly caller: AiCaller; readonly target: GitTargetInput; readonly repo: string; readonly forge?: (ForgeAdapter & ChangeRequestProvider) | undefined };
export type GitPrBase = Base;
export type GitPrNumberInput = Base & { readonly prNumber: number };
export type GitPrCreateInput = Base & { readonly title: string; readonly body: string; readonly base?: string | undefined; readonly draft?: boolean | undefined };
export type GitPrMergeInput = GitPrNumberInput & { readonly method: PrMergeMethod; readonly deleteBranch?: boolean | undefined };
export type GitPrCommentInput = GitPrNumberInput & { readonly body: string; readonly replyToThreadId?: string | undefined };
export type GitPrResolveInput = GitPrNumberInput & { readonly threadId: string; readonly resolved: boolean };
export type GitPrOk = { readonly ok: true };

export interface IForgeStackOptions {
  /** The adapter under the provider. Default: the gh CLI adapter. */
  readonly adapter?: (ForgeAdapter & ChangeRequestProvider) | undefined;
  /** Clock of the cache, epoch milliseconds. */
  readonly now?: (() => number) | undefined;
  /** Called with the cache key prefix whose entries changed. The host connects it to the forge watcher (a write triggers an immediate read of a watched pull request). */
  readonly publish?: ((prefix: string) => void) | undefined;
}

export interface IForgeStack {
  readonly provider: CachedChangeRequestProvider;
  readonly cache: ForgeCache;
  /** Maps a repo folder to a RepoRef: the origin (or first) remote when there is one, else the folder itself. */
  repoOf(folder: string): Promise<RepoRef>;
}

/** GhCliForgeAdapter (a ChangeRequestProvider) -> CachedChangeRequestProvider over one ForgeCache. */
export function createForgeStack(options: IForgeStackOptions = {}): IForgeStack {
  const cache = new ForgeCache({ ...(options.now === undefined ? {} : { now: options.now }), ...(options.publish === undefined ? {} : { publish: options.publish }) });
  const provider = new CachedChangeRequestProvider(options.adapter ?? new GhCliForgeAdapter(), cache);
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
const injected = new WeakMap<ForgeAdapter & ChangeRequestProvider, IForgeStack>();
const stackOf = (input: Base): IForgeStack => {
  if (input.forge === undefined) return (shared ??= createForgeStack({ publish: refreshWatched }));
  let stack = injected.get(input.forge);
  if (stack === undefined) injected.set(input.forge, (stack = createForgeStack({ adapter: input.forge, publish: refreshWatched })));
  return stack;
};
const interactive = { priority: GitPriority.Interactive } as const;

/** Runs one call on the cached provider with the repo of the folder; ForgeError becomes git_failed. */
function viaForge<T>(input: Base, folder: string, call: (provider: CachedChangeRequestProvider, repo: RepoRef, signal: AbortSignal) => Promise<T>): Promise<T> {
  const stack = stackOf(input);
  return forged(async () => await call(stack.provider, await stack.repoOf(folder), new AbortController().signal));
}


export async function open(host: GitHost, input: Base, write: boolean): Promise<{ readonly resolved: ResolvedGitTarget; readonly folder: string }> {
  const resolved = await resolveGitTarget(host, { caller: input.caller, target: input.target, write });
  const folder = resolved.folders.find((one) => samePath(one, input.repo));
  if (folder === undefined) throw gitRefusal(false, AiErrorCode.InvalidInput, "repo is not a folder of this target");
  if (write && resolved.sessionId !== null) await refuseWhileTurnRuns(host, input.caller, resolved.sessionId);
  return { resolved, folder };
}

export async function forged<T>(work: () => Promise<T>): Promise<T> {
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
  return await viaForge(input, folder, (p, repo, signal) => p.detail(repo, input.prNumber, signal, interactive));
}

export type GitPrWatchInput = GitPrNumberInput & {
  /** A stable id of the app tab or connection. */
  readonly clientId: string;
  /** Timing of the per-host watch service. The first watch of a host sets it; used by tests. */
  readonly watch?: { readonly clock?: IClock | undefined; readonly random?: (() => number) | undefined } | undefined;
};
export type GitPrWatchOk = { readonly ok: true; readonly revision: number };

interface IWatchEntry {
  readonly stack: IForgeStack;
  readonly ref: RepoRef;
  /** The cache key of the detail of this pull request: a write prefix that matches it triggers a read. */
  readonly detailKey: string;
  readonly key: IForgeWatchKey;
  readonly service: ForgeWatchService;
}

/** The watched pull requests per host, and all of them for the cache publish hook. */
const watched = new WeakMap<object, Map<string, IWatchEntry>>();
const registries = new Set<Map<string, IWatchEntry>>();

/** The ForgeCache publish hook: a write invalidated the prefix; a watched pull request under it reads now. Other prefixes do nothing. */
function refreshWatched(prefix: string): void {
  for (const entries of registries) {
    for (const entry of entries.values()) if (entry.detailKey.startsWith(prefix)) entry.service.refresh(entry.key);
  }
}

const normal = { priority: GitPriority.Normal } as const;

function watchServiceOf(host: GitHost, input: GitPrWatchInput): ForgeWatchService {
  let entries = watched.get(host);
  if (entries === undefined) {
    entries = new Map();
    watched.set(host, entries);
    registries.add(entries);
  }
  const known = entries;
  return forgeWatchOf(host, {
    ...(input.watch?.clock === undefined ? {} : { clock: input.watch.clock }),
    ...(input.watch?.random === undefined ? {} : { random: input.watch.random }),
    read: async (key, signal): Promise<IForgeWatchRead> => {
      const entry = known.get(watchId(key));
      if (entry === undefined) throw new Error("no such watch");
      const detail = await entry.stack.provider.detail(entry.ref, key.number, signal, normal);
      return { value: detail, checksPending: detail.checks.some((check) => check.status === "queued" || check.status === "in_progress"), state: detail.pr.state.toLowerCase() };
    },
  });
}

export async function gitPrWatch(host: GitHost, input: GitPrWatchInput): Promise<GitPrWatchOk> {
  const { resolved, folder } = await open(host, input, false);
  const stack = stackOf(input);
  const ref = await forged(() => stack.repoOf(folder));
  const service = watchServiceOf(host, input);
  const key: IForgeWatchKey = { provider: stack.provider.id, repo: ref.repo, number: input.prNumber };
  watched.get(host)!.set(watchId(key), { stack, ref, key, service, detailKey: forgeKey(stack.provider.id, ref.host, ref.repo, KeyKind.PrDetail, String(input.prNumber)) });
  return { ok: true, revision: service.watch(key, input.clientId, resolved.sessionId ?? resolved.projectId) };
}

export async function gitPrUnwatch(host: GitHost, input: GitPrWatchInput): Promise<GitPrOk> {
  const { folder } = await open(host, input, false);
  const stack = stackOf(input);
  const ref = await forged(() => stack.repoOf(folder));
  watchServiceOf(host, input).unwatch({ provider: stack.provider.id, repo: ref.repo, number: input.prNumber }, input.clientId);
  return { ok: true };
}

/** Stops the watches of a host (host dispose). */
export function disposeForgePrWatch(host: object): void {
  disposeForgeWatch(host);
  const entries = watched.get(host);
  if (entries !== undefined) registries.delete(entries);
  watched.delete(host);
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
