import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { Id, Timestamp } from "../wire/Primitives";
import { Issue, IssueActor, IssueActorKind, IssueCloseReason, IssueEvent, IssueState } from "../wire/Views";

const str = z.string();
const issueId = Id.meta({ description: "The issue's id" });
const labels = z.array(str.min(1)).meta({ description: "Lower case, trimmed; at most 20, each at most 50 characters" });

const NEW = { host: "NEW", hostStatus: "NEW" } as const;

export const issues = methodsOf([
  defineMethod({
    method: "issues.create",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/issues`, status: 200 },
    summary: "Make an issue (the app's task), `open`, on a project's board; with `session_id` it is also on that chat's board and takes the chat's project",
    params: z.strictObject({
      title: str.min(1).meta({ description: "At most 200 characters" }),
      body: str.optional().meta({ description: "Markdown, at most 20000 characters" }),
      project_id: Id.optional().meta({ description: "The project; needed unless `session_id` is given (then it must be the chat's project)" }),
      session_id: Id.optional().meta({ description: "The chat whose board the issue is on" }),
      parent_id: Id.optional().meta({ description: "An issue of the same project this one is a part of" }),
      milestone_id: Id.optional(),
      assignee: IssueActor.optional(),
      labels: labels.optional(),
      position: z.number().optional().meta({ description: "Order on a board, lowest first; default 0" }),
      external_ref: str.optional().meta({ description: "A reference to the same work elsewhere (a forge issue url or number)" }),
    }),
    result: Issue,
    errors: ["issue_invalid", "label_conflict", "project_not_found", "project_forbidden"],
    scope: Scope.IssuesWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "issues.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/issues/{issue_id}`, status: 200 },
    summary: "One issue with its labels",
    params: z.strictObject({ issue_id: issueId }),
    result: Issue,
    errors: ["issue_not_found"],
    scope: Scope.IssuesRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "issues.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/issues`, status: 200 },
    summary: "A board: the issues of a project, or only those of one chat (a subset of the project's), by position then number",
    params: z.strictObject({
      project_id: Id.optional().meta({ description: "The project; needed unless `session_id` is given" }),
      session_id: Id.optional().meta({ description: "Only this chat's board (the project is the chat's)" }),
      state: IssueState.optional(),
      number: z.number().int().positive().optional(),
      milestone_id: Id.optional(),
      assignee: str.optional().meta({ description: "`person:<id>` or `agent:<name>`" }),
      label: str.optional(),
      cursor: cursorParam,
      limit: limitParam(1, 200, 50),
    }),
    result: page(Issue),
    errors: ["issue_invalid", "project_not_found", "invalid_cursor", "invalid_input"],
    scope: Scope.IssuesRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "issues.update",
    transport: "rest",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/issues/{issue_id}`, status: 200 },
    summary: "Change an issue; each change is logged. A state change must follow the transition table, `closed` needs a `close_reason`, and a write over a copy that is out of date is refused",
    params: z.strictObject({
      issue_id: issueId,
      state: IssueState.optional(),
      close_reason: IssueCloseReason.optional().meta({ description: "Needed when the issue is `closed` after the change; refused otherwise" }),
      assignee: IssueActor.nullable().optional().meta({ description: "null removes the assignee" }),
      labels: labels.optional().meta({ description: "The whole label set after the change" }),
      title: str.min(1).optional(),
      body: str.optional(),
      milestone_id: Id.nullable().optional().meta({ description: "null clears the milestone" }),
      position: z.number().optional(),
      expected_updated_at: Timestamp.optional().meta({ description: "The `updated_at` the caller read; another write since then is `issue_conflict`. Left out: the stored one" }),
    }),
    result: Issue,
    errors: ["issue_not_found", "issue_invalid", "issue_transition_invalid", "issue_review_required", "issue_conflict", "label_conflict", "project_forbidden"],
    scope: Scope.IssuesWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "issues.comment",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/issues/{issue_id}/comments`, status: 200 },
    summary: "Add a comment to the log of an issue",
    params: z.strictObject({ issue_id: issueId, text: str.min(1).meta({ description: "At most 10000 characters" }) }),
    result: IssueEvent,
    errors: ["issue_not_found", "issue_invalid", "project_forbidden"],
    scope: Scope.IssuesWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "issues.events",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/issues/{issue_id}/events`, status: 200 },
    summary: "The log of an issue (changes and comments), oldest first",
    params: z.strictObject({ issue_id: issueId }),
    result: page(IssueEvent),
    errors: ["issue_not_found"],
    scope: Scope.IssuesRead,
    ...NEW,
    idempotent: true,
  }),
]);
