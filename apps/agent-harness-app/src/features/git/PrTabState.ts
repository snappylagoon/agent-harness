import { assertNever } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import type { GitPr, GitPrCheck, GitPrMergeMethod, GitPrThread, GitPrUnavailableReason } from "../../client/PullRequests";

/**
 * State of the PR tab (what a person types and which dialog is open; the pull request itself is server data).
 *
 * Every flow has one owner and one phase:
 *   composer  closed --ComposerOpened--> editing --ComposerSent--> sending --ComposerDone--> closed
 *             sending --ComposerFailed--> failed --ComposerChanged--> editing;  editing|failed --ComposerClosed--> closed
 *   reply     none --ReplyOpened--> editing --ReplySent--> sending --ReplyDone--> none (draft cleared)
 *             sending --ReplyFailed--> failed --ReplyChanged--> editing;  editing|failed --ReplyClosed--> none (draft kept)
 *   create    editing --CreateSubmitted--> submitting --CreateFailed--> failed --CreateEdited--> editing
 *             (CreateDone resets the form: the next answer of `git.pr.current` is `ok`)
 *   merge     closed --MergeRequested--> confirming --MergeConfirmed--> merging --MergeDone--> closed
 *             merging --MergeFailed--> failed --MergeConfirmed (retry)--> merging;  confirming|failed --MergeDismissed--> closed
 *   branch    idle --UpdateBranchStarted--> pending --UpdateBranchDone--> idle;  pending --UpdateBranchFailed--> failed
 * An event that does not fit the phase is ignored.
 */

export const PrFilter = { All: "all", Humans: "humans", Bots: "bots" } as const;
export type PrFilter = (typeof PrFilter)[keyof typeof PrFilter];

export const ComposerPhase = { Closed: "closed", Editing: "editing", Sending: "sending", Failed: "failed" } as const;
export type Composer =
  | { readonly phase: typeof ComposerPhase.Closed }
  | { readonly phase: typeof ComposerPhase.Editing; readonly draft: string }
  | { readonly phase: typeof ComposerPhase.Sending; readonly draft: string }
  | { readonly phase: typeof ComposerPhase.Failed; readonly draft: string; readonly message: string };

export const ReplyPhase = { None: "none", Editing: "editing", Sending: "sending", Failed: "failed" } as const;
export type Reply =
  | { readonly phase: typeof ReplyPhase.None }
  | { readonly phase: typeof ReplyPhase.Editing; readonly threadId: string }
  | { readonly phase: typeof ReplyPhase.Sending; readonly threadId: string }
  | { readonly phase: typeof ReplyPhase.Failed; readonly threadId: string; readonly message: string };

export const CreatePhase = { Editing: "editing", Submitting: "submitting", Failed: "failed" } as const;
export type CreateStatus =
  | { readonly phase: typeof CreatePhase.Editing }
  | { readonly phase: typeof CreatePhase.Submitting }
  | { readonly phase: typeof CreatePhase.Failed; readonly message: string };
export type CreateForm = { readonly title: string; readonly base: string; readonly body: string; readonly asDraft: boolean };

export const MergePhase = { Closed: "closed", Confirming: "confirming", Merging: "merging", Failed: "failed" } as const;
export type MergeDialog =
  | { readonly phase: typeof MergePhase.Closed }
  | { readonly phase: typeof MergePhase.Confirming }
  | { readonly phase: typeof MergePhase.Merging }
  | { readonly phase: typeof MergePhase.Failed; readonly message: string };

export const BranchPhase = { Idle: "idle", Pending: "pending", Failed: "failed" } as const;
export type BranchUpdate =
  | { readonly phase: typeof BranchPhase.Idle }
  | { readonly phase: typeof BranchPhase.Pending }
  | { readonly phase: typeof BranchPhase.Failed; readonly message: string };

export type PrTabState = {
  readonly filter: PrFilter;
  readonly composer: Composer;
  readonly reply: Reply;
  /** The text of each thread reply, kept while another thread is replied to. */
  readonly replyDrafts: Readonly<Record<string, string>>;
  readonly createForm: CreateForm;
  readonly create: CreateStatus;
  readonly method: GitPrMergeMethod;
  readonly merge: MergeDialog;
  readonly branch: BranchUpdate;
  /** A plain message of a failed action with no form of its own (resolve a thread). */
  readonly notice: string | null;
};

export const INITIAL_PR_TAB_STATE: PrTabState = {
  filter: PrFilter.All,
  composer: { phase: ComposerPhase.Closed },
  reply: { phase: ReplyPhase.None },
  replyDrafts: {},
  createForm: { title: "", base: "", body: "", asDraft: false },
  create: { phase: CreatePhase.Editing },
  method: "merge",
  merge: { phase: MergePhase.Closed },
  branch: { phase: BranchPhase.Idle },
  notice: null,
};

export const PrTabEventKind = {
  FilterChanged: "filter_changed",
  ComposerOpened: "composer_opened",
  ComposerChanged: "composer_changed",
  ComposerSent: "composer_sent",
  ComposerDone: "composer_done",
  ComposerFailed: "composer_failed",
  ComposerClosed: "composer_closed",
  ReplyOpened: "reply_opened",
  ReplyChanged: "reply_changed",
  ReplySent: "reply_sent",
  ReplyDone: "reply_done",
  ReplyFailed: "reply_failed",
  ReplyClosed: "reply_closed",
  CreateEdited: "create_edited",
  CreateSubmitted: "create_submitted",
  CreateFailed: "create_failed",
  CreateDone: "create_done",
  MethodChanged: "method_changed",
  MergeRequested: "merge_requested",
  MergeConfirmed: "merge_confirmed",
  MergeDone: "merge_done",
  MergeFailed: "merge_failed",
  MergeDismissed: "merge_dismissed",
  UpdateBranchStarted: "update_branch_started",
  UpdateBranchDone: "update_branch_done",
  UpdateBranchFailed: "update_branch_failed",
  UpdateBranchDismissed: "update_branch_dismissed",
  NoticeShown: "notice_shown",
  NoticeDismissed: "notice_dismissed",
  RepoChanged: "repo_changed",
} as const;

export type PrTabEvent =
  | { readonly kind: typeof PrTabEventKind.FilterChanged; readonly filter: PrFilter }
  | { readonly kind: typeof PrTabEventKind.ComposerOpened }
  | { readonly kind: typeof PrTabEventKind.ComposerChanged; readonly draft: string }
  | { readonly kind: typeof PrTabEventKind.ComposerSent }
  | { readonly kind: typeof PrTabEventKind.ComposerDone }
  | { readonly kind: typeof PrTabEventKind.ComposerFailed; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.ComposerClosed }
  | { readonly kind: typeof PrTabEventKind.ReplyOpened; readonly threadId: string }
  | { readonly kind: typeof PrTabEventKind.ReplyChanged; readonly threadId: string; readonly draft: string }
  | { readonly kind: typeof PrTabEventKind.ReplySent; readonly threadId: string }
  | { readonly kind: typeof PrTabEventKind.ReplyDone; readonly threadId: string }
  | { readonly kind: typeof PrTabEventKind.ReplyFailed; readonly threadId: string; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.ReplyClosed }
  | { readonly kind: typeof PrTabEventKind.CreateEdited; readonly change: Partial<CreateForm> }
  | { readonly kind: typeof PrTabEventKind.CreateSubmitted }
  | { readonly kind: typeof PrTabEventKind.CreateFailed; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.CreateDone }
  | { readonly kind: typeof PrTabEventKind.MethodChanged; readonly method: GitPrMergeMethod }
  | { readonly kind: typeof PrTabEventKind.MergeRequested }
  | { readonly kind: typeof PrTabEventKind.MergeConfirmed }
  | { readonly kind: typeof PrTabEventKind.MergeDone }
  | { readonly kind: typeof PrTabEventKind.MergeFailed; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.MergeDismissed }
  | { readonly kind: typeof PrTabEventKind.UpdateBranchStarted }
  | { readonly kind: typeof PrTabEventKind.UpdateBranchDone }
  | { readonly kind: typeof PrTabEventKind.UpdateBranchFailed; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.UpdateBranchDismissed }
  | { readonly kind: typeof PrTabEventKind.NoticeShown; readonly message: string }
  | { readonly kind: typeof PrTabEventKind.NoticeDismissed }
  | { readonly kind: typeof PrTabEventKind.RepoChanged };

export function reducePrTab(state: PrTabState, event: PrTabEvent): PrTabState {
  const { composer, reply, create, merge, branch } = state;
  switch (event.kind) {
    case PrTabEventKind.FilterChanged:
      return { ...state, filter: event.filter };
    case PrTabEventKind.ComposerOpened:
      return composer.phase === ComposerPhase.Closed ? { ...state, composer: { phase: ComposerPhase.Editing, draft: "" } } : state;
    case PrTabEventKind.ComposerChanged:
      return composer.phase === ComposerPhase.Editing || composer.phase === ComposerPhase.Failed ? { ...state, composer: { phase: ComposerPhase.Editing, draft: event.draft } } : state;
    case PrTabEventKind.ComposerSent:
      return composer.phase === ComposerPhase.Editing || composer.phase === ComposerPhase.Failed ? { ...state, composer: { phase: ComposerPhase.Sending, draft: composer.draft } } : state;
    case PrTabEventKind.ComposerDone:
      return composer.phase === ComposerPhase.Sending ? { ...state, composer: { phase: ComposerPhase.Closed } } : state;
    case PrTabEventKind.ComposerFailed:
      return composer.phase === ComposerPhase.Sending ? { ...state, composer: { phase: ComposerPhase.Failed, draft: composer.draft, message: event.message } } : state;
    case PrTabEventKind.ComposerClosed:
      return composer.phase === ComposerPhase.Sending ? state : { ...state, composer: { phase: ComposerPhase.Closed } };
    case PrTabEventKind.ReplyOpened:
      return reply.phase === ReplyPhase.Sending ? state : { ...state, reply: { phase: ReplyPhase.Editing, threadId: event.threadId } };
    case PrTabEventKind.ReplyChanged:
      if (reply.phase === ReplyPhase.Sending) return state;
      return { ...state, reply: { phase: ReplyPhase.Editing, threadId: event.threadId }, replyDrafts: { ...state.replyDrafts, [event.threadId]: event.draft } };
    case PrTabEventKind.ReplySent:
      return (reply.phase === ReplyPhase.Editing || reply.phase === ReplyPhase.Failed) && reply.threadId === event.threadId ? { ...state, reply: { phase: ReplyPhase.Sending, threadId: event.threadId } } : state;
    case PrTabEventKind.ReplyDone: {
      if (reply.phase !== ReplyPhase.Sending || reply.threadId !== event.threadId) return state;
      const { [event.threadId]: _sent, ...rest } = state.replyDrafts;
      return { ...state, reply: { phase: ReplyPhase.None }, replyDrafts: rest };
    }
    case PrTabEventKind.ReplyFailed:
      return reply.phase === ReplyPhase.Sending && reply.threadId === event.threadId ? { ...state, reply: { phase: ReplyPhase.Failed, threadId: event.threadId, message: event.message } } : state;
    case PrTabEventKind.ReplyClosed:
      return reply.phase === ReplyPhase.Sending ? state : { ...state, reply: { phase: ReplyPhase.None } };
    case PrTabEventKind.CreateEdited:
      return create.phase === CreatePhase.Submitting ? state : { ...state, createForm: { ...state.createForm, ...event.change }, create: { phase: CreatePhase.Editing } };
    case PrTabEventKind.CreateSubmitted:
      return create.phase === CreatePhase.Submitting ? state : { ...state, create: { phase: CreatePhase.Submitting } };
    case PrTabEventKind.CreateFailed:
      return create.phase === CreatePhase.Submitting ? { ...state, create: { phase: CreatePhase.Failed, message: event.message } } : state;
    case PrTabEventKind.CreateDone:
      return create.phase === CreatePhase.Submitting ? { ...state, createForm: INITIAL_PR_TAB_STATE.createForm, create: { phase: CreatePhase.Editing } } : state;
    case PrTabEventKind.MethodChanged:
      return { ...state, method: event.method };
    case PrTabEventKind.MergeRequested:
      return merge.phase === MergePhase.Closed || merge.phase === MergePhase.Failed ? { ...state, merge: { phase: MergePhase.Confirming } } : state;
    case PrTabEventKind.MergeConfirmed:
      return merge.phase === MergePhase.Confirming || merge.phase === MergePhase.Failed ? { ...state, merge: { phase: MergePhase.Merging } } : state;
    case PrTabEventKind.MergeDone:
      return merge.phase === MergePhase.Merging ? { ...state, merge: { phase: MergePhase.Closed } } : state;
    case PrTabEventKind.MergeFailed:
      return merge.phase === MergePhase.Merging ? { ...state, merge: { phase: MergePhase.Failed, message: event.message } } : state;
    case PrTabEventKind.MergeDismissed:
      return merge.phase === MergePhase.Merging ? state : { ...state, merge: { phase: MergePhase.Closed } };
    case PrTabEventKind.UpdateBranchStarted:
      return branch.phase === BranchPhase.Pending ? state : { ...state, branch: { phase: BranchPhase.Pending } };
    case PrTabEventKind.UpdateBranchDone:
      return branch.phase === BranchPhase.Pending ? { ...state, branch: { phase: BranchPhase.Idle } } : state;
    case PrTabEventKind.UpdateBranchFailed:
      return branch.phase === BranchPhase.Pending ? { ...state, branch: { phase: BranchPhase.Failed, message: event.message } } : state;
    case PrTabEventKind.UpdateBranchDismissed:
      return branch.phase === BranchPhase.Failed ? { ...state, branch: { phase: BranchPhase.Idle } } : state;
    case PrTabEventKind.NoticeShown:
      return { ...state, notice: event.message };
    case PrTabEventKind.NoticeDismissed:
      return { ...state, notice: null };
    case PrTabEventKind.RepoChanged:
      return INITIAL_PR_TAB_STATE;
    default:
      return assertNever(event, "pr tab event");
  }
}

export const replyDraft = (state: PrTabState, threadId: string): string => state.replyDrafts[threadId] ?? "";

// ── Derived data ────────────────────────────────────────────────────────────

export const filterLabel = (filter: PrFilter): string => {
  switch (filter) {
    case PrFilter.All: return "All";
    case PrFilter.Humans: return "Humans";
    case PrFilter.Bots: return "Bots";
    default: return assertNever(filter, "pr filter");
  }
};

const isBotThread = (thread: GitPrThread): boolean => thread.comments[0]?.isBot === true;

/** Comments of a filter segment (a comment counts once, wherever it sits). */
export function filterCount(threads: readonly GitPrThread[], filter: PrFilter): number {
  const comments = threads.flatMap((thread) => thread.comments);
  switch (filter) {
    case PrFilter.All: return comments.length;
    case PrFilter.Humans: return comments.filter((one) => !one.isBot).length;
    case PrFilter.Bots: return comments.filter((one) => one.isBot).length;
    default: return assertNever(filter, "pr filter");
  }
}

export function threadsOfFilter(threads: readonly GitPrThread[], filter: PrFilter): readonly GitPrThread[] {
  switch (filter) {
    case PrFilter.All: return threads;
    case PrFilter.Humans: return threads.filter((one) => !isBotThread(one));
    case PrFilter.Bots: return threads.filter(isBotThread);
    default: return assertNever(filter, "pr filter");
  }
}

export type ThreadGroups = {
  /** Unresolved review threads. */
  readonly needsReview: readonly GitPrThread[];
  /** Issue comments. */
  readonly conversation: readonly GitPrThread[];
  /** Resolved review threads. */
  readonly resolved: readonly GitPrThread[];
};

export function groupThreads(threads: readonly GitPrThread[]): ThreadGroups {
  return {
    needsReview: threads.filter((one) => one.kind === "review" && !one.isResolved),
    conversation: threads.filter((one) => one.kind === "issue"),
    resolved: threads.filter((one) => one.kind === "review" && one.isResolved),
  };
}

export const MergeBlock = { Merged: "merged", Closed: "closed", Draft: "draft", Conflicts: "conflicts", Blocked: "blocked" } as const;
export type MergeBlock = (typeof MergeBlock)[keyof typeof MergeBlock];
export type MergeGate = { readonly available: true } | { readonly available: false; readonly block: MergeBlock; readonly reason: string };

const BLOCK_TEXT: Readonly<Record<MergeBlock, string>> = {
  [MergeBlock.Merged]: "Already merged",
  [MergeBlock.Closed]: "The pull request is closed",
  [MergeBlock.Draft]: "A draft cannot be merged: mark it ready for review first",
  [MergeBlock.Conflicts]: "Merge conflicts must be resolved first",
  [MergeBlock.Blocked]: "Blocked: required checks or reviews are not met",
};
const blocked = (block: MergeBlock): MergeGate => ({ available: false, block, reason: BLOCK_TEXT[block] });

export function mergeGate(pr: Pick<GitPr, "state" | "mergeable" | "mergeStateStatus">): MergeGate {
  if (pr.state === "MERGED") return blocked(MergeBlock.Merged);
  if (pr.state === "CLOSED") return blocked(MergeBlock.Closed);
  if (pr.state === "DRAFT" || pr.mergeStateStatus === "DRAFT") return blocked(MergeBlock.Draft);
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return blocked(MergeBlock.Conflicts);
  if (pr.mergeStateStatus === "BLOCKED") return blocked(MergeBlock.Blocked);
  return { available: true };
}

export const canUpdateBranch = (pr: Pick<GitPr, "state" | "mergeStateStatus">): boolean => pr.mergeStateStatus === "BEHIND" && (pr.state === "OPEN" || pr.state === "DRAFT");

export const mergeMethodLabel = (method: GitPrMergeMethod): string => {
  switch (method) {
    case "merge": return "Merge PR";
    case "squash": return "Squash and merge";
    case "rebase": return "Rebase and merge";
    default: return assertNever(method, "merge method");
  }
};

export const isFailingCheck = (check: Pick<GitPrCheck, "conclusion">): boolean => check.conclusion === "failure" || check.conclusion === "timed_out";

export const failingChecksOf = (checks: readonly GitPrCheck[]): readonly GitPrCheck[] => checks.filter(isFailingCheck);

export const failingChecksText = (count: number): string => `${count} failing ${count === 1 ? "check" : "checks"} — Inspect details or start an AI fix pass`;

export const checksSummary = (counts: Pick<GitPr["counts"], "passing" | "failing" | "pending">): string => `${counts.passing} passing · ${counts.failing} failing · ${counts.pending} pending`;

/** The PR sub-tab shows a dot when a check fails or a review thread waits for an answer. */
export const prNeedsAttention = (pr: Pick<GitPr, "counts" | "state">): boolean => (pr.state === "OPEN" || pr.state === "DRAFT") && (pr.counts.failing > 0 || pr.counts.unresolvedThreads > 0);

export const unavailableText = (reason: GitPrUnavailableReason): string => {
  switch (reason) {
    case "no_remote": return "This repository has no remote. Add one (for example `git remote add origin <url>`) to use pull requests.";
    case "unsupported_forge": return "Pull requests are supported for GitHub remotes only.";
    case "cli_missing": return "The GitHub CLI (`gh`) is not installed. Install it from https://cli.github.com, then refresh.";
    case "auth_required": return "The GitHub CLI is not signed in. Run `gh auth login` in a terminal, then refresh.";
    default: return assertNever(reason, "pr unavailable reason");
  }
};

/** A plain message for a failed pull request call. */
export const prFailureText = (code: string | null, message: string): string =>
  code === AiErrorCode.TurnInProgress ? "A turn of this session is running. Wait for it to finish, then try again." : message;

// ── AI handoff prompts (put in the chat draft; a person sends them) ─────────

type PrRef = Pick<GitPr, "number" | "title" | "headRef" | "baseRef" | "url">;
const prLine = (pr: PrRef): string => `Pull request #${pr.number} "${pr.title}" (${pr.headRef} → ${pr.baseRef}): ${pr.url}`;
const spot = (thread: GitPrThread): string => thread.path === undefined ? "conversation" : `${thread.path}${thread.line === undefined ? "" : `:${thread.line}`}`;

export function fixChecksPrompt(pr: PrRef, failing: readonly GitPrCheck[]): string {
  const lines = failing.map((check) => `- ${check.name}${check.detailsUrl === undefined ? "" : ` — ${check.detailsUrl}`}`);
  return [
    prLine(pr),
    "",
    `These CI checks fail on pull request #${pr.number}:`,
    ...lines,
    "",
    "Find the cause of each failure from the check details, fix it in this working tree and run the relevant tests. Do not push.",
  ].join("\n");
}

export function addressThreadPrompt(pr: PrRef, thread: GitPrThread): string {
  const quoted = thread.comments.map((one) => `${one.author}: ${one.body}`).join("\n\n");
  return [
    prLine(pr),
    "",
    `Address this review thread on pull request #${pr.number} (${spot(thread)}):`,
    "",
    quoted,
    "",
    "Make the change the reviewer asks for in this working tree, or explain why not. Do not push.",
  ].join("\n");
}

export function summarizeCommentsPrompt(pr: PrRef, threads: readonly GitPrThread[]): string {
  const lines = groupThreads(threads).needsReview.map((one) => `- ${spot(one)} — ${one.comments[0]?.body.split("\n")[0] ?? ""}`);
  return [prLine(pr), "", `Summarize the open review threads of pull request #${pr.number} and propose how to address them:`, ...lines].join("\n");
}
