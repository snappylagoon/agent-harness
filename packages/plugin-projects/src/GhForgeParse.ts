import { CheckConclusion, CheckStatus, ForgeError, ForgeErrorCode, PrMergeable, PrMergeState, PrState, ThreadKind } from "./ForgeAdapter";
import type { IPr, IPrCheck, IPrComment, IPrCounts, IPrIssueLink, IPrReaction, IPrThread } from "./ForgeAdapter";
import { GITHUB_CAPABILITIES } from "./ProviderTypes";
import type { PrDetail, PrStack, PrStackMember } from "./ProviderTypes";

type Json = Record<string, unknown>;

export const bad = (what: string): ForgeError => new ForgeError(ForgeErrorCode.BadOutput, `gh returned unreadable ${what}`);

/** True for a bot account: `__typename` Bot or a login ending in `[bot]`. */
export const isBotAuthor = (author: Json | null): boolean => str(author?.["__typename"]) === "Bot" || str(author?.["login"]).endsWith("[bot]");

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw bad(what);
  }
}

export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const str = (value: unknown): string => (typeof value === "string" ? value : "");
export const optStr = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const objects = (value: unknown): Json[] => list(value).filter(isObject);

function oneOf<T extends string>(set: Readonly<Record<string, T>>, value: unknown, fallback: T): T {
  const text = str(value).toUpperCase();
  return Object.values(set).find((entry) => entry.toUpperCase() === text) ?? fallback;
}

const PENDING_STATES = new Set(["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED", "REQUESTED"]);
const CONCLUSIONS: Readonly<Record<string, CheckConclusion>> = {
  SUCCESS: CheckConclusion.Success,
  FAILURE: CheckConclusion.Failure,
  ERROR: CheckConclusion.Failure,
  STARTUP_FAILURE: CheckConclusion.Failure,
  CANCELLED: CheckConclusion.Cancelled,
  SKIPPED: CheckConclusion.Skipped,
  NEUTRAL: CheckConclusion.Neutral,
  STALE: CheckConclusion.Neutral,
  TIMED_OUT: CheckConclusion.TimedOut,
  ACTION_REQUIRED: CheckConclusion.ActionRequired,
};

interface ICheckOrigin {
  readonly workflow: string | undefined;
  readonly app?: string | undefined;
}

interface ICheckLinks {
  readonly detailsUrl: string | undefined;
  readonly completedAt: string | undefined;
}

interface ICheckParts {
  readonly name: string;
  readonly origin: ICheckOrigin;
  /** Upper-case gh state or conclusion word. */
  readonly state: string;
  readonly links: ICheckLinks;
  readonly startedAt: unknown;
}

function buildCheck(parts: ICheckParts): IPrCheck {
  const { name, state } = parts;
  const { workflow } = parts.origin;
  const { detailsUrl } = parts.links;
  const pending = PENDING_STATES.has(state);
  /** gh prints a zero time for a check that is not finished. */
  const completedAt = pending ? undefined : parts.links.completedAt;
  const started = Date.parse(str(parts.startedAt));
  const done = completedAt === undefined ? Number.NaN : Date.parse(completedAt);
  const appName = workflow ?? parts.origin.app;
  return {
    id: `${workflow ?? ""}:${name}`,
    name,
    status: !pending ? CheckStatus.Completed : state === "IN_PROGRESS" ? CheckStatus.InProgress : CheckStatus.Queued,
    conclusion: pending ? null : (CONCLUSIONS[state] ?? CheckConclusion.Neutral),
    ...(Number.isNaN(started) || Number.isNaN(done) || done < started ? {} : { durationMs: done - started }),
    ...(completedAt === undefined || Number.isNaN(done) ? {} : { completedAt }),
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    ...(appName === undefined ? {} : { appName }),
  };
}

/** One `statusCheckRollup` node (GraphQL contexts or `gh pr view --json statusCheckRollup`): a CheckRun or a StatusContext. */
function parseRollupNode(raw: Json): IPrCheck {
  const suite = isObject(raw["checkSuite"]) ? raw["checkSuite"] : null;
  const workflowRun = suite !== null && isObject(suite["workflowRun"]) ? suite["workflowRun"] : null;
  const workflow = optStr(raw["workflowName"]) ?? (workflowRun !== null && isObject(workflowRun["workflow"]) ? optStr(workflowRun["workflow"]["name"]) : undefined);
  const app = suite !== null && isObject(suite["app"]) ? optStr(suite["app"]["name"]) : undefined;
  if (raw["context"] !== undefined || str(raw["__typename"]) === "StatusContext") {
    return buildCheck({ name: str(raw["context"]), origin: { workflow, app }, state: str(raw["state"]).toUpperCase(), links: { detailsUrl: optStr(raw["targetUrl"]), completedAt: undefined }, startedAt: raw["startedAt"] ?? raw["createdAt"] });
  }
  const status = str(raw["status"]).toUpperCase();
  const state = status === "COMPLETED" ? str(raw["conclusion"]).toUpperCase() || "NEUTRAL" : status === "IN_PROGRESS" ? "IN_PROGRESS" : "QUEUED";
  return buildCheck({ name: str(raw["name"]), origin: { workflow, app }, state, links: { detailsUrl: optStr(raw["detailsUrl"]), completedAt: optStr(raw["completedAt"]) }, startedAt: raw["startedAt"] });
}

export function parseRollupChecks(nodes: unknown): IPrCheck[] {
  return objects(nodes).map(parseRollupNode);
}

const reactionsOf = (raw: unknown): IPrReaction[] =>
  objects(raw)
    .map((group) => ({ content: str(group["content"]), count: Number((group["reactors"] as Json | undefined)?.["totalCount"] ?? 0) }))
    .filter((reaction) => reaction.content !== "" && reaction.count > 0);

export function parseComment(raw: Json): IPrComment {
  const author = isObject(raw["author"]) ? raw["author"] : null;
  const login = str(author?.["login"]);
  const avatarUrl = optStr(author?.["avatarUrl"]);
  const url = optStr(raw["url"]);
  return {
    id: str(raw["id"]),
    author: login === "" ? "ghost" : login,
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    isBot: isBotAuthor(author),
    body: str(raw["body"]),
    createdAt: str(raw["createdAt"]),
    updatedAt: str(raw["updatedAt"]),
    ...(url === undefined ? {} : { url }),
    reactions: reactionsOf(raw["reactionGroups"]),
  };
}

export function parseReviewThread(raw: Json): IPrThread {
  const path = optStr(raw["path"]);
  const line = typeof raw["line"] === "number" ? raw["line"] : undefined;
  return {
    id: str(raw["id"]),
    kind: ThreadKind.Review,
    isResolved: raw["isResolved"] === true,
    isOutdated: raw["isOutdated"] === true,
    ...(path === undefined ? {} : { path }),
    ...(line === undefined ? {} : { line }),
    comments: objects((raw["comments"] as Json | undefined)?.["nodes"]).map(parseComment),
  };
}

export function parseIssueThread(raw: Json): IPrThread {
  const comment = parseComment(raw);
  return { id: comment.id, kind: ThreadKind.Issue, isResolved: false, isOutdated: false, comments: [comment] };
}

export function countsOf(checks: readonly IPrCheck[], threads: readonly IPrThread[]): IPrCounts {
  const comments = threads.flatMap((thread) => thread.comments);
  return {
    passing: checks.filter((c) => c.conclusion === CheckConclusion.Success || c.conclusion === CheckConclusion.Neutral || c.conclusion === CheckConclusion.Skipped).length,
    failing: checks.filter((c) => c.conclusion === CheckConclusion.Failure || c.conclusion === CheckConclusion.TimedOut || c.conclusion === CheckConclusion.ActionRequired).length,
    pending: checks.filter((c) => c.status !== CheckStatus.Completed).length,
    unresolvedThreads: threads.filter((t) => t.kind === ThreadKind.Review && !t.isResolved).length,
    totalComments: comments.length,
    humanComments: comments.filter((c) => !c.isBot).length,
    botComments: comments.filter((c) => c.isBot).length,
  };
}

const linkedIssues = (raw: unknown): IPrIssueLink[] =>
  objects(raw)
    .filter((issue) => typeof issue["number"] === "number")
    .map((issue) => ({ number: issue["number"] as number, url: str(issue["url"]) }));

/**
 * Maps `gh pr view --json ...,statusCheckRollup`: the check counts come from the rollup of the same call.
 * Thread and comment counts are 0 here; the PR tab takes full counts from the detail read.
 */
export function parsePrView(text: string): IPr {
  const raw = parseJson(text, "pull request");
  return prOf(raw, countsOf(isObject(raw) ? parseRollupChecks(raw["statusCheckRollup"]) : [], []));
}

function prOf(raw: unknown, counts: IPrCounts): IPr {
  if (!isObject(raw) || typeof raw["number"] !== "number") throw bad("pull request");

  const draft = raw["isDraft"] === true;
  const author = isObject(raw["author"]) ? str(raw["author"]["login"]) : "";
  const decision = str(raw["reviewDecision"]);
  return {
    number: raw["number"],
    title: str(raw["title"]),
    url: str(raw["url"]),
    state: draft && str(raw["state"]).toUpperCase() === "OPEN" ? PrState.Draft : oneOf(PrState, raw["state"], PrState.Open),
    author: author === "" ? "ghost" : author,
    headRef: str(raw["headRefName"]),
    baseRef: str(raw["baseRefName"]),
    updatedAt: str(raw["updatedAt"]),
    linkedIssues: linkedIssues(raw["closingIssuesReferences"]),
    mergeable: oneOf(PrMergeable, raw["mergeable"], PrMergeable.Unknown),
    mergeStateStatus: draft ? PrMergeState.Draft : oneOf(PrMergeState, raw["mergeStateStatus"], PrMergeState.Blocked),
    reviewDecision: decision === "" ? null : decision,
    counts,
  };
}

export interface IPageInfo {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

export interface IRateLimit {
  readonly remaining: number;
  readonly resetAt: string;
}

const pageInfoOf = (connection: unknown): IPageInfo => {
  const info = isObject(connection) && isObject(connection["pageInfo"]) ? connection["pageInfo"] : null;
  return { hasNextPage: info?.["hasNextPage"] === true, endCursor: optStr(info?.["endCursor"]) ?? null };
};

function pullRequestOf(text: string, what: string): Json | null {
  const root = parseJson(text, what);
  const data = isObject(root) && isObject(root["data"]) ? root["data"] : null;
  if (data === null) throw bad(what);
  const repository = isObject(data["repository"]) ? data["repository"] : null;
  return repository !== null && isObject(repository["pullRequest"]) ? repository["pullRequest"] : null;
}

/** The `rateLimit { remaining resetAt }` field of a GraphQL answer, or null when absent or unreadable. */
export function parseRateLimit(text: string): IRateLimit | null {
  try {
    const root = JSON.parse(text) as unknown;
    const limit = isObject(root) && isObject(root["data"]) && isObject(root["data"]["rateLimit"]) ? root["data"]["rateLimit"] : null;
    return limit !== null && typeof limit["remaining"] === "number" ? { remaining: limit["remaining"], resetAt: str(limit["resetAt"]) } : null;
  } catch {
    return null;
  }
}

const stackMemberOf = (node: Json, isCurrent: boolean): PrStackMember | null => {
  const number = typeof node["number"] === "number" ? node["number"] : 0;
  const headRef = str(node["headRefName"]);
  if (number <= 0 || headRef === "") return null;
  const raw = str(node["state"]);
  const state = raw === PrState.Merged ? PrState.Merged : raw === PrState.Closed ? PrState.Closed : node["isDraft"] === true ? PrState.Draft : PrState.Open;
  return { number, title: str(node["title"]), state, url: str(node["url"]), headRef, baseRef: str(node["baseRefName"]), isCurrent };
};

/** The other pull requests of the repository in the detail answer; empty when the list is missing. */
function candidatesOf(text: string): PrStackMember[] {
  const root = parseJson(text, "pull request detail");
  const repository = isObject(root) && isObject(root["data"]) && isObject(root["data"]["repository"]) ? root["data"]["repository"] : null;
  const candidates = repository !== null && isObject(repository["stackCandidates"]) ? repository["stackCandidates"] : null;
  return objects(candidates?.["nodes"]).map((node) => stackMemberOf(node, false)).filter((member): member is PrStackMember => member !== null);
}

/**
 * Builds the stack of `current` from the pull requests of the repository by walking the branch links: the parent of a pull request is the one whose head branch is its base branch.
 * Walks up to the root, then down the unique child path (it stops where two children share a base). Returns null for a chain of one. A branch cycle ends the walk safely.
 */
export function buildPrStack(current: PrStackMember | null, candidates: readonly PrStackMember[]): PrStack | null {
  if (current === null) return null;
  const others = candidates.filter((member) => member.number !== current.number);
  const rank = (member: PrStackMember): number => (member.state === PrState.Merged ? 1 : 0);
  const parentOf = (member: PrStackMember): PrStackMember | undefined => others.filter((o) => o.headRef === member.baseRef).sort((a, b) => rank(a) - rank(b))[0];
  const childrenOf = (member: PrStackMember): PrStackMember[] => others.filter((o) => o.baseRef === member.headRef);
  const seen = new Set<number>([current.number]);
  const chain: PrStackMember[] = [current];
  for (let up = parentOf(current); up !== undefined && !seen.has(up.number); up = parentOf(up)) {
    seen.add(up.number);
    chain.unshift(up);
  }
  for (let kids = childrenOf(current); kids.length === 1 && !seen.has(kids[0]!.number); kids = childrenOf(kids[0]!)) {
    seen.add(kids[0]!.number);
    chain.push(kids[0]!);
  }
  if (chain.length < 2) return null;
  return { key: String(chain[0]!.number), members: chain, position: chain.indexOf(current) + 1, size: chain.length };
}

export interface IDetailPage {
  readonly detail: PrDetail;
  /** Paging state of the review threads: a follow-up read is needed only when `hasNextPage`. */
  readonly threadsPage: IPageInfo;
}

/** Reads the answer of the batched detail query. A missing pull request is a NotFound error. */
export function parseDetail(text: string): IDetailPage {
  const pr = pullRequestOf(text, "pull request detail");
  if (pr === null) throw new ForgeError(ForgeErrorCode.NotFound, "pull request not found");
  const nodes = (key: string): Json[] => objects((pr[key] as Json | undefined)?.["nodes"]);
  const commit = objects((pr["commits"] as Json | undefined)?.["nodes"])[0];
  const rollup = isObject(commit?.["commit"]) && isObject(commit["commit"]["statusCheckRollup"]) ? commit["commit"]["statusCheckRollup"] : null;
  const checks = parseRollupChecks((rollup?.["contexts"] as Json | undefined)?.["nodes"]);
  const threads = [...nodes("reviewThreads").map(parseReviewThread), ...nodes("comments").map(parseIssueThread)];
  return { detail: { pr: prOf({ ...pr, closingIssuesReferences: nodes("closingIssuesReferences") }, countsOf(checks, threads)), checks, threads, stack: GITHUB_CAPABILITIES.stack ? buildPrStack(stackMemberOf(pr, true), candidatesOf(text)) : null }, threadsPage: pageInfoOf(pr["reviewThreads"]) };
}

/** Reads one follow-up page of review threads. */
export function parseThreadPage(text: string): { threads: IPrThread[]; page: IPageInfo } {
  const pr = pullRequestOf(text, "review threads");
  if (pr === null) throw new ForgeError(ForgeErrorCode.NotFound, "pull request not found");
  const connection = pr["reviewThreads"];
  return { threads: objects(isObject(connection) ? connection["nodes"] : []).map(parseReviewThread), page: pageInfoOf(connection) };
}
