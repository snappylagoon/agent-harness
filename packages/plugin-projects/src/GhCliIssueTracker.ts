import { existsSync } from "node:fs";

import { ProviderId } from "@agent-harness/core";

import { ForgeError, ForgeErrorCode } from "./ForgeAdapter";
import { GH_READ_TIMEOUT_MS, admitForgeCall, defaultGhRunner, ghFailure, locateGh, unavailableReason } from "./GhCliForgeAdapter";
import type { GhRunner, IGhCliOptions, IGhRunResult } from "./GhCliForgeAdapter";
import { COMMENT_FIELDS, ISSUE_FIELDS, parseIssueComments, parseIssueDetail, parseIssueSearch } from "./GhIssueParse";
import { scheduleForge } from "./GitAsync";
import { GitPriority } from "./GitScheduler";
import { abortable } from "./GithubChangeRequestProvider";
import type { IssueTracker } from "./IssueTracker";
import { renderIssueSearch } from "./IssueSearchQuery";
import { GITHUB_CAPABILITIES } from "./ProviderTypes";
import type { CommentPage, IssueDetail, IssueListResult, IssueQuery, IssueRef, TrackerSource } from "./ProviderTypes";
import { NO_PROMPT_ENV, userEnvironment } from "./UserEnv";

export const ISSUE_COMMENTS_PAGE_SIZE = 30;
const GITHUB_HOST = "github.com";
const NOT_FOUND = /could not resolve to (?:an? )?(?:issue|repository|node)|NOT_FOUND|http 404/i;

export const ISSUE_SEARCH_QUERY = `query($q:String!,$first:Int!,$after:String){search(query:$q,type:ISSUE,first:$first,after:$after){issueCount pageInfo{hasNextPage endCursor} nodes{... on Issue{${ISSUE_FIELDS}}}}}`;
export const ISSUE_DETAIL_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){${ISSUE_FIELDS} body}}}`;
export const ISSUE_COMMENTS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){issue(number:$number){comments(first:${String(ISSUE_COMMENTS_PAGE_SIZE)},after:$after){pageInfo{hasNextPage endCursor} nodes{${COMMENT_FIELDS}}}}}}`;

/** Issues from GitHub through the locally authenticated `gh` CLI: one `gh api graphql` spawn per page. */
export class GhCliIssueTracker implements IssueTracker {
  readonly id = ProviderId.Github;
  readonly capabilities = GITHUB_CAPABILITIES;
  private readonly run: GhRunner;
  private readonly env: () => Record<string, string>;
  private readonly exists: (path: string) => boolean;
  private readonly platform: NodeJS.Platform;
  private readonly schedule: typeof scheduleForge;

  constructor(options: Pick<IGhCliOptions, "run" | "env" | "exists" | "platform" | "schedule"> = {}) {
    this.run = options.run ?? defaultGhRunner;
    this.env = options.env ?? (() => userEnvironment());
    this.exists = options.exists ?? existsSync;
    this.platform = options.platform ?? process.platform;
    this.schedule = options.schedule ?? scheduleForge;
  }

  list(source: TrackerSource, query: IssueQuery, signal: AbortSignal): Promise<IssueListResult> {
    return abortable(signal, async () => {
      try {
        const args = this.graphql(source, ISSUE_SEARCH_QUERY, { q: renderIssueSearch(source, query), ...(query.cursor === undefined ? {} : { after: query.cursor }) }, { first: String(query.limit) });
        return { status: "ok", page: parseIssueSearch(await this.gh(source, args, signal)) };
      } catch (error) {
        const reason = unavailableReason(error);
        if (reason === null) throw error;
        return { status: "unavailable", reason, detail: (error as Error).message };
      }
    });
  }

  get(source: TrackerSource, ref: IssueRef, signal: AbortSignal): Promise<IssueDetail> {
    return abortable(signal, async () => parseIssueDetail(await this.gh(source, this.issueCall(source, ref, ISSUE_DETAIL_QUERY, undefined), signal)));
  }

  comments(source: TrackerSource, ref: IssueRef, cursor: string | undefined, signal: AbortSignal): Promise<CommentPage> {
    return abortable(signal, async () => parseIssueComments(await this.gh(source, this.issueCall(source, ref, ISSUE_COMMENTS_QUERY, cursor), signal)));
  }

  private issueCall(source: TrackerSource, ref: IssueRef, query: string, cursor: string | undefined): string[] {
    const number = /^#(\d+)$/.exec(ref.key)?.[1];
    const [owner = "", name = ""] = source.project.split("/");
    if (number === undefined || owner === "" || name === "") throw new ForgeError(ForgeErrorCode.NotFound, `issue ${ref.key} not found`);
    return this.graphql(source, query, { owner, name, ...(cursor === undefined ? {} : { after: cursor }) }, { number });
  }

  /** `gh api graphql` as an argument array: string variables with -f, typed ones with -F. */
  private graphql(source: TrackerSource, query: string, strings: Record<string, string>, typed: Record<string, string>): string[] {
    const args = ["api", "graphql", ...(source.host.toLowerCase() === GITHUB_HOST ? [] : ["--hostname", source.host]), "-f", `query=${query}`];
    for (const [name, value] of Object.entries(strings)) args.push("-f", `${name}=${value}`);
    for (const [name, value] of Object.entries(typed)) args.push("-F", `${name}=${value}`);
    return args;
  }

  private async gh(source: TrackerSource, args: readonly string[], signal: AbortSignal): Promise<string> {
    if (source.provider !== ProviderId.Github) throw new ForgeError(ForgeErrorCode.UnsupportedForge, `${source.provider} is not a GitHub tracker`);
    const exe = locateGh(this.env(), this.exists, this.platform);
    if (exe === null) throw new ForgeError(ForgeErrorCode.CliMissing, "the GitHub CLI (gh) was not found");
    const release = await admitForgeCall(this.schedule, { priority: GitPriority.Normal, write: false }, signal);
    let result: IGhRunResult;
    try {
      result = await this.run(exe, args, { cwd: process.cwd(), env: { ...this.env(), ...NO_PROMPT_ENV }, timeoutMs: GH_READ_TIMEOUT_MS, signal });
    } catch (error) {
      if (signal.aborted) throw new ForgeError(ForgeErrorCode.Aborted, "gh api was aborted");
      throw error;
    } finally {
      release();
    }
    if (result.aborted === true) throw new ForgeError(ForgeErrorCode.Aborted, "gh api was aborted");
    if (result.code === 0) return result.stdout;
    if (result.timedOut !== true && NOT_FOUND.test(result.stderr)) throw new ForgeError(ForgeErrorCode.NotFound, "issue not found");
    throw ghFailure(args, result);
  }
}

