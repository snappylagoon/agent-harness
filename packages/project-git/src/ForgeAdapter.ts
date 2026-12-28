/** Forge-agnostic pull request model. Fields are camelCase; the protocol layer maps them to the snake_case wire. */

import type { GitPriority } from "./GitScheduler";
import type { PrDetail } from "./ProviderTypes";

export const PrState = { Open: "OPEN", Draft: "DRAFT", Merged: "MERGED", Closed: "CLOSED" } as const;
export type PrState = (typeof PrState)[keyof typeof PrState];

export const PrMergeable = { Mergeable: "MERGEABLE", Conflicting: "CONFLICTING", Unknown: "UNKNOWN" } as const;
export type PrMergeable = (typeof PrMergeable)[keyof typeof PrMergeable];

export const PrMergeState = { Behind: "BEHIND", Blocked: "BLOCKED", Clean: "CLEAN", Dirty: "DIRTY", Unstable: "UNSTABLE", Draft: "DRAFT" } as const;
export type PrMergeState = (typeof PrMergeState)[keyof typeof PrMergeState];

export const PrMergeMethod = { Merge: "merge", Squash: "squash", Rebase: "rebase" } as const;
export type PrMergeMethod = (typeof PrMergeMethod)[keyof typeof PrMergeMethod];

export const ForgeUnavailableReason = { NoRemote: "no_remote", UnsupportedForge: "unsupported_forge", CliMissing: "cli_missing", AuthRequired: "auth_required" } as const;
export type ForgeUnavailableReason = (typeof ForgeUnavailableReason)[keyof typeof ForgeUnavailableReason];

export const CheckStatus = { Queued: "queued", InProgress: "in_progress", Completed: "completed" } as const;
export type CheckStatus = (typeof CheckStatus)[keyof typeof CheckStatus];

export const CheckConclusion = {
  Success: "success",
  Failure: "failure",
  Neutral: "neutral",
  Cancelled: "cancelled",
  Skipped: "skipped",
  TimedOut: "timed_out",
  ActionRequired: "action_required",
} as const;
export type CheckConclusion = (typeof CheckConclusion)[keyof typeof CheckConclusion];

export const ThreadKind = { Review: "review", Issue: "issue" } as const;
export type ThreadKind = (typeof ThreadKind)[keyof typeof ThreadKind];

export const ForgeErrorCode = {
  NoRemote: "no_remote",
  UnsupportedForge: "unsupported_forge",
  CliMissing: "cli_missing",
  AuthRequired: "auth_required",
  CliFailed: "cli_failed",
  BadOutput: "bad_output",
  TimedOut: "timed_out",
  NoBranch: "no_branch",
  RateLimited: "rate_limited",
  NotFound: "not_found",
  Busy: "busy",
  Aborted: "aborted",
} as const;
export type ForgeErrorCode = (typeof ForgeErrorCode)[keyof typeof ForgeErrorCode];

export class ForgeError extends Error {
  constructor(
    readonly code: ForgeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ForgeError";
  }
}

export interface IPrCounts {
  readonly passing: number;
  readonly failing: number;
  readonly pending: number;
  readonly unresolvedThreads: number;
  readonly totalComments: number;
  readonly humanComments: number;
  readonly botComments: number;
}

export interface IPrIssueLink {
  readonly number: number;
  readonly url: string;
}

export interface IPr {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: PrState;
  readonly author: string;
  readonly headRef: string;
  readonly baseRef: string;
  readonly updatedAt: string;
  readonly linkedIssues: readonly IPrIssueLink[];
  readonly mergeable: PrMergeable;
  readonly mergeStateStatus: PrMergeState;
  readonly reviewDecision: string | null;
  readonly counts: IPrCounts;
}

export type PrCurrent =
  | { readonly status: "ok"; readonly pr: IPr }
  | { readonly status: "none"; readonly branch: string; readonly defaultBranch: string; readonly remote: string }
  | { readonly status: "unavailable"; readonly reason: ForgeUnavailableReason; readonly detail: string };

export interface IPrCheck {
  readonly id: string;
  readonly name: string;
  readonly status: CheckStatus;
  readonly conclusion: CheckConclusion | null;
  readonly durationMs?: number;
  readonly completedAt?: string;
  readonly detailsUrl?: string;
  readonly appName?: string;
}

export interface IPrReaction {
  readonly content: string;
  readonly count: number;
}

export interface IPrComment {
  readonly id: string;
  readonly author: string;
  readonly avatarUrl?: string;
  readonly isBot: boolean;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly url?: string;
  readonly reactions: readonly IPrReaction[];
}

export interface IPrThread {
  readonly id: string;
  readonly kind: ThreadKind;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly path?: string;
  readonly line?: number;
  readonly comments: readonly IPrComment[];
}

export interface ICreatePr {
  readonly title: string;
  readonly body: string;
  readonly base?: string;
  readonly draft?: boolean;
}

export interface IMergePr {
  readonly number: number;
  readonly method: PrMergeMethod;
  readonly deleteBranch?: boolean;
}

export interface IPostComment {
  readonly number: number;
  readonly body: string;
  /** A review-thread id: the comment becomes a reply in that thread. Without it a new PR comment is posted. */
  readonly replyToThreadId?: string;
}

/** What the right sidebar needs from a forge. Reads never throw for "unavailable"; `currentPr` reports it as a value. */
/** Per-call scheduling: the admission priority (reads default to Normal, writes to Interactive) and a signal that aborts the call. */
export interface IForgeCallOptions {
  readonly priority?: GitPriority;
  readonly signal?: AbortSignal;
}

export interface ForgeAdapter {
  currentPr(repo: string, opts?: IForgeCallOptions): Promise<PrCurrent>;
  /** One batched read: the pull request with full counts, its checks and its threads. */
  prDetail(repo: string, number: number, opts?: IForgeCallOptions): Promise<PrDetail>;
  listChecks(repo: string, number: number, opts?: IForgeCallOptions): Promise<readonly IPrCheck[]>;
  listComments(repo: string, number: number, opts?: IForgeCallOptions): Promise<readonly IPrThread[]>;
  createPr(repo: string, input: ICreatePr, opts?: IForgeCallOptions): Promise<IPr>;
  updateBranch(repo: string, number: number, opts?: IForgeCallOptions): Promise<void>;
  mergePr(repo: string, input: IMergePr, opts?: IForgeCallOptions): Promise<void>;
  postComment(repo: string, input: IPostComment, opts?: IForgeCallOptions): Promise<void>;
  resolveThread(repo: string, threadId: string, resolved: boolean, opts?: IForgeCallOptions): Promise<void>;
}
