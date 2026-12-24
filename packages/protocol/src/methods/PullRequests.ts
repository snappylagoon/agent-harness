import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { GitTarget } from "./Git";

const str = z.string();
const count = z.number().int().nonnegative();
const GIT_PR = `${HARNESS_PREFIX}/git/pr`;

const repo = str.min(1).meta({ description: "One of the folders of the target (the `path` of `git.status`)" });
const clientId = str.min(1).meta({ description: "A stable id of this app tab or connection" });
const prNumber = z.number().int().positive().meta({ description: "The number of the pull request" });

export const GitPrState = z.enum(["OPEN", "DRAFT", "MERGED", "CLOSED"]);
export const GitPrMergeMethod = z.enum(["merge", "squash", "rebase"]);
export const GitPrUnavailableReason = z.enum(["no_remote", "unsupported_forge", "cli_missing", "auth_required"]);

export const GitPr = z.object({
  number: prNumber,
  title: str,
  url: str,
  state: GitPrState,
  author: str,
  head_ref: str,
  base_ref: str,
  updated_at: str,
  linked_issues: z.array(z.object({ number: prNumber, url: str })),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  merge_state_status: z.enum(["BEHIND", "BLOCKED", "CLEAN", "DIRTY", "UNSTABLE", "DRAFT"]),
  review_decision: str.nullable(),
  counts: z.object({ passing: count, failing: count, pending: count, unresolved_threads: count, total_comments: count, human_comments: count, bot_comments: count }),
});

export const GitPrStackMember = z.object({
  number: prNumber,
  title: str,
  url: str,
  state: GitPrState,
  head_ref: str,
  base_ref: str,
  is_current: z.boolean(),
});

export const GitPrStack = z.object({
  key: str.meta({ description: "The number of the root pull request of the stack" }),
  members: z.array(GitPrStackMember).min(2).meta({ description: "Root first; each member targets the branch of the one before it" }),
  position: prNumber.meta({ description: "1-based index of this pull request in `members`" }),
  size: prNumber,
});

export const GitPrCurrent = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), pr: GitPr }),
  z.object({ status: z.literal("none"), branch: str, default_branch: str, remote: str }),
  z.object({ status: z.literal("unavailable"), reason: GitPrUnavailableReason, detail: str }),
]);

export const GitPrCheck = z.object({
  id: str,
  name: str,
  status: z.enum(["queued", "in_progress", "completed"]),
  conclusion: z.enum(["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required"]).nullable(),
  duration_ms: count.optional(),
  completed_at: str.optional(),
  details_url: str.optional(),
  app_name: str.optional(),
});

export const GitPrComment = z.object({
  id: str,
  author: str,
  avatar_url: str.optional(),
  is_bot: z.boolean(),
  body: str.meta({ description: "Untrusted text: render it as plain text or safe Markdown" }),
  created_at: str,
  updated_at: str,
  url: str.optional(),
  reactions: z.array(z.object({ content: str, count })),
});

export const GitPrThread = z.object({
  id: str,
  kind: z.enum(["review", "issue"]),
  is_resolved: z.boolean(),
  is_outdated: z.boolean(),
  path: str.optional(),
  line: count.optional(),
  comments: z.array(GitPrComment),
});

const READ_ERRORS = ["session_not_found", "session_forbidden", "project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found", "invalid_input", "git_failed"] as const;
const WRITE_ERRORS = [...READ_ERRORS, "turn_in_progress"] as const;

const post = (route: string) => ({ verb: "POST", route: `${GIT_PR}/${route}`, status: 200 }) as const;
const base = { transport: "rest", host: "NEW", hostStatus: "NEW" } as const;

export const gitPullRequests = methodsOf([
  defineMethod({
    ...base,
    method: "git.pr.current",
    rest: post("current"),
    summary: "The pull request of the checked out branch of one repo folder, found with the `gh` CLI: `ok` with the pull request, `none` when the branch has none, or `unavailable` with a reason (`no_remote`, `unsupported_forge`, `cli_missing`, `auth_required`). This is the slim read: the comment counts `counts.unresolved_threads`, `counts.total_comments`, `counts.human_comments` and `counts.bot_comments` are 0; take the full counts from `git.pr.detail`",
    params: z.strictObject({ target: GitTarget, repo }),
    result: GitPrCurrent,
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.checks",
    rest: post("checks"),
    summary: "The CI checks of a pull request, with status, conclusion and duration",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber }),
    result: z.object({ checks: z.array(GitPrCheck) }),
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.detail",
    rest: post("detail"),
    summary: "The pull request, its CI checks and its review threads and issue comments, from one forge read; the pull request carries the full comment counts. `stack` is the chain of pull requests it belongs to (two or more, root first), or null when it is alone or the provider has no stacks",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber }),
    result: z.object({ pr: GitPr, checks: z.array(GitPrCheck), threads: z.array(GitPrThread), stack: GitPrStack.nullable() }),
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.watch",
    rest: post("watch"),
    summary: "Holds a watch of the pull request for this client. The host re-reads it on a cadence (15 s while a check runs, 60 s when open, 15 min when merged or closed) and publishes `forge.pr_changed` with a revision only on a real change. Renew the watch by calling again (the lease is 10 minutes); the call does one read when the data is older than the cadence. The client does not poll",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber, client_id: clientId }),
    result: z.object({ ok: z.literal(true), revision: count.meta({ description: "The revision of the watch now: 0 before the first read, 1 on the first value, then +1 per change" }) }),
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.unwatch",
    rest: post("unwatch"),
    summary: "Releases the watch of this client on a pull request; the host stops the watch 30 s after the last client left",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber, client_id: clientId }),
    result: z.object({ ok: z.literal(true) }),
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.comments",
    rest: post("comments"),
    summary: "The review threads and issue comments of a pull request, with the author kind (`is_bot`), the resolved and outdated state, and reactions",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber }),
    result: z.object({ threads: z.array(GitPrThread) }),
    errors: READ_ERRORS,
    scope: Scope.ProjectsRead,
    idempotent: true,
  }),
  defineMethod({
    ...base,
    method: "git.pr.create",
    rest: post("create"),
    summary: "Push the branch if needed and open a pull request with `gh pr create`; refused `turn_in_progress` while a turn of the session runs; answers the pull request",
    params: z.strictObject({ target: GitTarget, repo, title: str.min(1), body: str, base: str.min(1).optional(), draft: z.boolean().optional() }),
    result: GitPr,
    errors: WRITE_ERRORS,
    scope: Scope.ProjectsWrite,
    idempotent: false,
  }),
  defineMethod({
    ...base,
    method: "git.pr.update_branch",
    rest: post("update-branch"),
    summary: "Update the branch of a pull request from its base (`gh pr update-branch`)",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber }),
    result: z.object({ ok: z.literal(true) }),
    errors: WRITE_ERRORS,
    scope: Scope.ProjectsWrite,
    idempotent: false,
  }),
  defineMethod({
    ...base,
    method: "git.pr.merge",
    rest: post("merge"),
    summary: "Merge a pull request with `gh pr merge` (`merge`, `squash` or `rebase`, and `delete_branch`); refused `turn_in_progress` while a turn of the session runs",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber, method: GitPrMergeMethod, delete_branch: z.boolean().optional() }),
    result: z.object({ ok: z.literal(true) }),
    errors: WRITE_ERRORS,
    scope: Scope.ProjectsWrite,
    idempotent: false,
  }),
  defineMethod({
    ...base,
    method: "git.pr.comment",
    rest: post("comment"),
    summary: "Post a new comment on a pull request, or a reply in a review thread with `reply_to_thread_id`",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber, body: str.min(1), reply_to_thread_id: str.min(1).optional() }),
    result: z.object({ ok: z.literal(true) }),
    errors: WRITE_ERRORS,
    scope: Scope.ProjectsWrite,
    idempotent: false,
  }),
  defineMethod({
    ...base,
    method: "git.pr.resolve_thread",
    rest: post("resolve-thread"),
    summary: "Resolve or unresolve a review thread of a pull request",
    params: z.strictObject({ target: GitTarget, repo, pr_number: prNumber, thread_id: str.min(1), resolved: z.boolean() }),
    result: z.object({ ok: z.literal(true) }),
    errors: WRITE_ERRORS,
    scope: Scope.ProjectsWrite,
    idempotent: true,
  }),
]);
