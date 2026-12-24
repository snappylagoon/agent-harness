import { AiErrorCode, ProviderId } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { ForgeError, ForgeErrorCode, ForgeUnavailableReason, GhCliIssueTracker, IssueSort, IssueState, readRemotes } from "@agent-harness/plugin-projects";
import type { CommentPage, IRemote, IssueDetail, IssueListResult, IssueQuery, IssueRef, IssueSummary, IssueTracker, ProviderCapabilities, ProviderUnavailable, TrackerSource } from "@agent-harness/plugin-projects";

import { gitRefusal } from "./Branches";
import type { GitTargetInput } from "./Branches";
import type { GitHost } from "./Git";
import { forged, open } from "./PullRequests";

export const ISSUES_DEFAULT_LIMIT = 25;
const DEFAULT_HOSTS: Readonly<Partial<Record<ProviderId, string>>> = { [ProviderId.Github]: "github.com" };
const UPSTREAM = "upstream";
const ORIGIN = "origin";

/** What a caller (or the project setting) names; every part is optional. `remote` picks which remote of a repo names the tracker. */
export type IssueSourceChoice = { readonly provider?: ProviderId | undefined; readonly host?: string | undefined; readonly project?: string | undefined; readonly remote?: typeof ORIGIN | typeof UPSTREAM | undefined };
export type TrackerSetting = { readonly provider: ProviderId; readonly host?: string | undefined; readonly project: string };

/** A resolved source, or the reason none could be found (an "unavailable" value, not an error). */
export type SourceResolution = { readonly source: TrackerSource } | ProviderUnavailable;

/** Explicit source > project tracker setting > the remote of the repo (`origin`, or `upstream` for a fork). Pure. */
export function resolveSource(input: { readonly explicit?: IssueSourceChoice | undefined; readonly setting?: TrackerSetting | null | undefined; readonly remotes: readonly IRemote[] }): SourceResolution {
  const { explicit, setting, remotes } = input;
  const wanted = explicit?.remote ?? ORIGIN;
  const remote = remotes.find((one) => one.name === wanted) ?? (explicit?.remote === undefined ? remotes[0] : undefined);
  const named = explicit?.provider !== undefined && explicit.project !== undefined ? { provider: explicit.provider, host: explicit.host, project: explicit.project } : setting ?? null;
  if (named !== null) return { source: { provider: named.provider, host: named.host ?? remote?.parsed?.host ?? DEFAULT_HOSTS[named.provider] ?? "", project: named.project } };
  if (remote === undefined) return { status: "unavailable", reason: ForgeUnavailableReason.NoRemote, detail: explicit?.remote === undefined ? "the repo has no remote" : `the repo has no remote named ${explicit.remote}` };
  const parsed = remote.parsed;
  if (parsed === null) return { status: "unavailable", reason: ForgeUnavailableReason.NoRemote, detail: `the remote ${remote.name} is not a hosted repo` };
  if (parsed.forge === null) return { status: "unavailable", reason: ForgeUnavailableReason.UnsupportedForge, detail: `no issue tracker for ${parsed.host}` };
  return { source: { provider: parsed.forge, host: parsed.host, project: `${parsed.owner}/${parsed.repo}` } };
}

type IssuesHost = GitHost & { getSessionProject?: (input: { readonly caller: AiCaller; readonly sessionId: string }) => Promise<{ readonly project: { readonly id: string } | null }> };
type Base = {
  readonly caller: AiCaller;
  readonly target: GitTargetInput;
  readonly repo: string;
  readonly source?: IssueSourceChoice | undefined;
  readonly tracker?: IssueTracker | undefined;
  readonly remotes?: ((folder: string) => Promise<readonly IRemote[]>) | undefined;
};
export type GitIssuesBase = Base;
export type GitIssuesListInput = Base & Partial<Pick<IssueQuery, "text" | "state" | "assignee" | "labels" | "author" | "sort" | "cursor">> & { readonly limit?: number | undefined };
export type GitIssuesGetInput = Base & { readonly ref: IssueRef };
export type GitIssuesCommentsInput = GitIssuesGetInput & { readonly cursor?: string | undefined };

export type GitIssuesListOutput =
  | { readonly status: "ok"; readonly items: readonly IssueSummary[]; readonly nextCursor?: string; readonly total?: number; readonly capabilities: ProviderCapabilities; readonly source: TrackerSource }
  | ProviderUnavailable;

let shared: IssueTracker | undefined;
const trackerOf = (input: Base): IssueTracker => input.tracker ?? (shared ??= new GhCliIssueTracker());

async function settingOf(host: IssuesHost, input: Base, resolved: { readonly projectId: string | null; readonly sessionId: string | null }): Promise<TrackerSetting | null> {
  try {
    const projectId = resolved.projectId ?? (resolved.sessionId === null ? null : ((await host.getSessionProject?.({ caller: input.caller, sessionId: resolved.sessionId }))?.project?.id ?? null));
    if (projectId === null) return null;
    return (await host.getProject({ caller: input.caller, projectId })).tracker ?? null;
  } catch {
    return null;
  }
}

type Ready = { readonly folder: string; readonly source: TrackerSource; readonly tracker: IssueTracker };

async function ready(host: IssuesHost, input: Base): Promise<Ready | ProviderUnavailable> {
  const { resolved, folder } = await open(host, input, false);
  const remotes = await (input.remotes ?? ((dir: string) => readRemotes(dir)))(folder);
  const found = resolveSource({ explicit: input.source, setting: await settingOf(host, input, resolved), remotes });
  if (!("source" in found)) return found;
  const tracker = trackerOf(input);
  if (tracker.id !== found.source.provider) return { status: "unavailable", reason: ForgeUnavailableReason.UnsupportedForge, detail: `no issue tracker for ${found.source.provider}` };
  return { folder, source: found.source, tracker };
}

const mustBeReady = (one: Ready | ProviderUnavailable): Ready => {
  if ("source" in one) return one;
  throw gitRefusal(false, AiErrorCode.InvalidInput, one.detail);
};

async function tracked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ForgeError && error.code === ForgeErrorCode.NotFound) throw gitRefusal(false, AiErrorCode.InvalidInput, "issue not found");
    return await forged(() => Promise.reject(error));
  }
}

const sameProvider = (source: TrackerSource, ref: IssueRef): void => {
  if (ref.provider !== source.provider) throw gitRefusal(false, AiErrorCode.InvalidInput, "ref is not an issue of this tracker");
};

export async function gitIssuesList(host: IssuesHost, input: GitIssuesListInput): Promise<GitIssuesListOutput> {
  const one = await ready(host, input);
  if (!("source" in one)) return one;
  const query: IssueQuery = {
    ...(input.text === undefined || input.text === "" ? {} : { text: input.text }),
    state: input.state ?? IssueState.Open,
    ...(input.assignee === undefined ? {} : { assignee: input.assignee }),
    ...(input.labels === undefined || input.labels.length === 0 ? {} : { labels: input.labels }),
    ...(input.author === undefined ? {} : { author: input.author }),
    sort: input.sort ?? IssueSort.Updated,
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    limit: input.limit ?? ISSUES_DEFAULT_LIMIT,
  };
  const result: IssueListResult = await tracked(() => one.tracker.list(one.source, query, new AbortController().signal));
  if (result.status !== "ok") return result;
  const { items, nextCursor, total } = result.page;
  return { status: "ok", items, ...(nextCursor === undefined ? {} : { nextCursor }), ...(total === undefined ? {} : { total }), capabilities: one.tracker.capabilities, source: one.source };
}

export async function gitIssuesGet(host: IssuesHost, input: GitIssuesGetInput): Promise<IssueDetail> {
  const one = mustBeReady(await ready(host, input));
  sameProvider(one.source, input.ref);
  return await tracked(() => one.tracker.get(one.source, input.ref, new AbortController().signal));
}

export async function gitIssuesComments(host: IssuesHost, input: GitIssuesCommentsInput): Promise<CommentPage> {
  const one = mustBeReady(await ready(host, input));
  sameProvider(one.source, input.ref);
  return await tracked(() => one.tracker.comments(one.source, input.ref, input.cursor, new AbortController().signal));
}
