import { MilestoneState } from "../MilestoneState";
import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, Timestamp } from "../wire/Primitives";
import { Milestone, MilestoneView } from "../wire/Views";

const NEW = { host: "NEW", hostStatus: "NEW" } as const;
const route = HARNESS_PREFIX + "/projects/{project_id}/milestones";
const title = z.string().trim().min(1).max(200);

export const milestones = methodsOf([
  defineMethod({
    method: "milestones.create",
    transport: "rest",
    rest: { verb: "POST", route, status: 200 },
    summary: "Create an open milestone for a project",
    params: z.strictObject({ project_id: Id, title }),
    result: Milestone,
    errors: ["issue_invalid", "project_not_found", "project_forbidden"],
    scope: Scope.IssuesWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "milestones.list",
    transport: "rest",
    rest: { verb: "GET", route, status: 200 },
    summary: "List project milestones with total and completed issue counts",
    params: z.strictObject({ project_id: Id }),
    result: z.object({ items: z.array(MilestoneView) }),
    errors: ["project_not_found"],
    scope: Scope.IssuesRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "milestones.update",
    transport: "rest",
    rest: { verb: "PATCH", route: route + "/{milestone_id}", status: 200 },
    summary: "Rename, close or reopen a milestone using its last updated timestamp",
    params: z.strictObject({
      project_id: Id,
      milestone_id: Id,
      title: title.optional(),
      state: z.enum(MilestoneState).optional(),
      expected_updated_at: Timestamp,
    }),
    result: Milestone,
    errors: ["issue_invalid", "issue_conflict", "project_not_found", "project_forbidden"],
    scope: Scope.IssuesWrite,
    ...NEW,
    idempotent: false,
  }),
]);
