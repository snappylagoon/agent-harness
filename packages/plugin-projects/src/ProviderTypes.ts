import type { ProviderCapabilityKey, ProviderId } from "@agent-harness/core";
import type { ForgeUnavailableReason, IPr, IPrCheck, IPrThread } from "./ForgeAdapter";

/** Provider-neutral types shared by change-request providers and issue trackers. No provider name is tested outside a provider. */

export type ProviderCapabilities = { readonly [K in ProviderCapabilityKey]: boolean };

export const GITHUB_CAPABILITIES: ProviderCapabilities = {
  checks: true,
  reviewThreads: true,
  stack: false,
  resolveThread: true,
  issueSearch: true,
  issueComment: false,
  issueTransition: false,
  labels: true,
  milestones: true,
};

/** A repository on a host: `repo` is the provider path (owner/name); `dir` is the local checkout when there is one. */
export interface RepoRef {
  readonly host: string;
  readonly repo: string;
  readonly dir?: string;
}

/** Where a project reads issues from: a tracker provider and its project/repo key. */
export interface TrackerSource {
  readonly provider: ProviderId;
  readonly host: string;
  readonly project: string;
}

export interface IssueRef {
  readonly provider: ProviderId;
  readonly id: string;
  /** Human key, for example "#12" or "ENG-12". */
  readonly key: string;
}

export const IssueState = { Open: "open", Closed: "closed", All: "all" } as const;
export type IssueState = (typeof IssueState)[keyof typeof IssueState];

export const IssueSort = { Updated: "updated", Created: "created", Comments: "comments" } as const;
export type IssueSort = (typeof IssueSort)[keyof typeof IssueSort];

export interface IssueQuery {
  readonly text?: string;
  readonly state?: IssueState;
  readonly assignee?: string;
  readonly labels?: readonly string[];
  readonly author?: string;
  readonly sort?: IssueSort;
  readonly cursor?: string;
  readonly limit: number;
}

export interface IssueSummary {
  readonly ref: IssueRef;
  readonly title: string;
  readonly url: string;
  readonly state: IssueState;
  readonly author: string;
  readonly assignees: readonly string[];
  readonly labels: readonly string[];
  readonly commentCount: number;
  readonly updatedAt: string;
}

export interface IssueDetail extends IssueSummary {
  readonly body: string;
  readonly createdAt: string;
  readonly milestone?: string;
  readonly closedAt?: string;
}

export interface IssueComment {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly isBot: boolean;
  readonly avatarUrl?: string;
  readonly url?: string;
  readonly updatedAt?: string;
}

export interface IssuePage {
  readonly items: readonly IssueSummary[];
  readonly nextCursor?: string;
  readonly total?: number;
}

export interface CommentPage {
  readonly items: readonly IssueComment[];
  readonly nextCursor?: string;
}

/** Placeholder for stacked changes; filled in by the stack step. */
export interface PrStack {
  readonly members: readonly number[];
}

export interface PrDetail {
  readonly pr: IPr;
  readonly checks: readonly IPrCheck[];
  readonly threads: readonly IPrThread[];
  readonly stack: PrStack | null;
}

/** "Unavailable" is a value, not an exception, so the UI can render its reason. */
export interface ProviderUnavailable {
  readonly status: "unavailable";
  readonly reason: ForgeUnavailableReason;
  readonly detail: string;
}

export type IssueListResult = { readonly status: "ok"; readonly page: IssuePage } | ProviderUnavailable;
