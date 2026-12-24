import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { ISSUE_QUERY_STATES, ISSUE_SORTS, TRACKER_REMOTES } from "../wire/Projects";
import { ProviderId } from "../wire/Views";
import { GitTarget } from "./Git";
import { GitPrUnavailableReason } from "./PullRequests";

const str = z.string();
const count = z.number().int().nonnegative();
const GIT_ISSUES = `${HARNESS_PREFIX}/git/issues`;

const repo = str.min(1).meta({ description: "One of the folders of the target (the `path` of `git.status`)" });

export const ProviderIdWire = ProviderId;
export const IssueQueryState = z.enum(ISSUE_QUERY_STATES);
export const IssueSortWire = z.enum(ISSUE_SORTS);

export const TrackerSourceWire = z.strictObject({
  provider: ProviderIdWire.optional().meta({ description: "With `project`: read this tracker instead of the project setting and the remote" }),
  host: str.min(1).optional(),
  project: str.min(1).optional(),
  remote: z.enum(TRACKER_REMOTES).optional().meta({ description: "Which remote of the repo names the tracker; a fork picks `upstream`. Default `origin`" }),
});

export const IssueRefWire = z.strictObject({
  provider: ProviderIdWire,
  id: str.min(1),
  key: str.min(1).meta({ description: "The human key, for example `#12`" }),
});

export const ProviderCapabilitiesWire = z.object({
  checks: z.boolean(),
  review_threads: z.boolean(),
  stack: z.boolean(),
  resolve_thread: z.boolean(),
  issue_search: z.boolean(),
  issue_comment: z.boolean(),
  issue_transition: z.boolean(),
  labels: z.boolean(),
  milestones: z.boolean(),
});

export const ForgeIssueSummary = z.object({
  ref: IssueRefWire,
  title: str,
  url: str,
  state: IssueQueryState.exclude(["all"]),
  author: str,
  assignees: z.array(str),
  labels: z.array(str),
  comment_count: count,
  updated_at: str,
});

export const ForgeIssueDetail = ForgeIssueSummary.extend({
  body: str.meta({ description: "Untrusted text: render it as plain text or safe Markdown" }),
  created_at: str,
  milestone: str.optional(),
});

export const ForgeIssueComment = z.object({
  id: str,
  author: str,
  avatar_url: str.optional(),
  is_bot: z.boolean(),
  body: str.meta({ description: "Untrusted text: render it as plain text or safe Markdown" }),
  created_at: str,
  updated_at: str.optional(),
  url: str.optional(),
});

export const ForgeIssueSource = z.object({ provider: ProviderIdWire, host: str, project: str });

export const ForgeIssueList = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    items: z.array(ForgeIssueSummary),
    next_cursor: str.optional(),
    total: count.optional(),
    capabilities: ProviderCapabilitiesWire,
    source: ForgeIssueSource,
  }),
  z.object({ status: z.literal("unavailable"), reason: GitPrUnavailableReason, detail: str }),
]);

const READ_ERRORS = ["session_not_found", "session_forbidden", "project_not_found", "project_forbidden", "workspace_name_invalid", "worktree_not_found", "invalid_input", "git_failed"] as const;

const post = (route: string) => ({ verb: "POST", route: `${GIT_ISSUES}/${route}`, status: 200 }) as const;
const base = { transport: "rest", host: "NEW", hostStatus: "NEW", scope: Scope.ProjectsRead, idempotent: true, errors: READ_ERRORS } as const;
const where = { target: GitTarget, repo, source: TrackerSourceWire.optional().meta({ description: "Left out: the tracker setting of the project, else the remote of the repo" }) };

export const gitIssues = methodsOf([
  defineMethod({
    ...base,
    method: "git.issues.list",
    rest: post("list"),
    summary: "One page of the issues of the tracker of a repo (read only, GitHub through the `gh` CLI): `ok` with the items, a cursor, the capabilities of the provider and the source used, or `unavailable` with a reason",
    params: z.strictObject({
      ...where,
      query: str.optional().meta({ description: "Free text" }),
      state: IssueQueryState.optional().meta({ description: "Default `open`" }),
      assignee: str.min(1).optional(),
      labels: z.array(str.min(1)).optional(),
      author: str.min(1).optional(),
      sort: IssueSortWire.optional().meta({ description: "Default `updated`" }),
      cursor: str.min(1).optional(),
      limit: z.number().int().min(1).max(100).optional().meta({ description: "Default 25" }),
    }),
    result: ForgeIssueList,
  }),
  defineMethod({
    ...base,
    method: "git.issues.get",
    rest: post("get"),
    summary: "One issue with its body; an unknown issue is `invalid_input`",
    params: z.strictObject({ ...where, ref: IssueRefWire }),
    result: ForgeIssueDetail,
  }),
  defineMethod({
    ...base,
    method: "git.issues.comments",
    rest: post("comments"),
    summary: "One page of the comments of an issue, with the author kind (`is_bot`)",
    params: z.strictObject({ ...where, ref: IssueRefWire, cursor: str.min(1).optional() }),
    result: z.object({ items: z.array(ForgeIssueComment), next_cursor: str.optional() }),
  }),
]);
