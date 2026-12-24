import { CheckConclusion, CheckStatus, ForgeError, ForgeErrorCode, PrMergeable, PrMergeState, PrState, ThreadKind } from "./ForgeAdapter";
import type { IPr, IPrCheck, IPrComment, IPrCounts, IPrIssueLink, IPrReaction, IPrThread } from "./ForgeAdapter";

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

function parseCheck(raw: Json): IPrCheck {
  const state = str(raw["state"]).toUpperCase();
  const name = str(raw["name"]);
  const workflow = optStr(raw["workflow"]);
  const completedAt = optStr(raw["completedAt"]);
  const started = Date.parse(str(raw["startedAt"]));
  const done = completedAt === undefined ? Number.NaN : Date.parse(completedAt);
  const pending = PENDING_STATES.has(state);
  const conclusion = pending ? null : (CONCLUSIONS[state] ?? CheckConclusion.Neutral);
  const detailsUrl = optStr(raw["link"]);
  return {
    id: `${workflow ?? ""}:${name}`,
    name,
    status: !pending ? CheckStatus.Completed : state === "IN_PROGRESS" ? CheckStatus.InProgress : CheckStatus.Queued,
    conclusion,
    ...(Number.isNaN(started) || Number.isNaN(done) || done < started ? {} : { durationMs: done - started }),
    ...(completedAt === undefined || Number.isNaN(done) ? {} : { completedAt }),
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    ...(workflow === undefined ? {} : { appName: workflow }),
  };
}

export function parseChecks(text: string): IPrCheck[] {
  const value = parseJson(text, "checks");
  if (!Array.isArray(value)) throw bad("checks");
  return objects(value).map(parseCheck);
}

const reactionsOf = (raw: unknown): IPrReaction[] =>
  objects(raw)
    .map((group) => ({ content: str(group["content"]), count: Number((group["reactors"] as Json | undefined)?.["totalCount"] ?? 0) }))
    .filter((reaction) => reaction.content !== "" && reaction.count > 0);

function parseComment(raw: Json): IPrComment {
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

function parseReviewThread(raw: Json): IPrThread {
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

function parseIssueThread(raw: Json): IPrThread {
  const comment = parseComment(raw);
  return { id: comment.id, kind: ThreadKind.Issue, isResolved: false, isOutdated: false, comments: [comment] };
}

/** Reads the GraphQL document of the comments query: review threads first, then plain PR comments. */
export function parseThreads(text: string): IPrThread[] {
  const root = parseJson(text, "comments");
  const data = isObject(root) && isObject(root["data"]) ? root["data"] : null;
  const repository = data !== null && isObject(data["repository"]) ? data["repository"] : null;
  const pr = repository !== null && isObject(repository["pullRequest"]) ? repository["pullRequest"] : null;
  if (pr === null) throw bad("comments");
  const nodes = (key: string): Json[] => objects((pr[key] as Json | undefined)?.["nodes"]);
  return [...nodes("reviewThreads").map(parseReviewThread), ...nodes("comments").map(parseIssueThread)];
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

/** Maps `gh pr view --json` output; counts come from the checks and comments calls. */
export function parsePr(text: string, counts: IPrCounts): IPr {
  const raw = parseJson(text, "pull request");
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
