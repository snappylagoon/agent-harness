
import type { EntitySchema } from "@mikro-orm/core";

import { newIssue, newIssueEvent, newIssueLabel, newIssueLink, newMilestone } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, nullableText, table, text, uniqueIndex } from "./Columns";

export const IssueEntity: EntitySchema<any> = table(
  "Issue",
  "issues",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    projectId: text("project_id"),
    sessionId: nullableText("session_id"),
    parentId: nullableText("parent_id"),
    milestoneId: nullableText("milestone_id"),
    number: integer("number"),
    title: text("title"),
    body: text("body"),
    state: text("state"),
    closeReason: nullableText("close_reason"),
    assigneeKind: nullableText("assignee_kind"),
    assigneeRef: nullableText("assignee_ref"),
    createdByKind: text("created_by_kind"),
    createdByRef: text("created_by_ref"),
    externalRef: nullableText("external_ref"),
    position: integer("position"),
    createdAt: epoch("created_at", { nullable: false }),
    updatedAt: epoch("updated_at", { nullable: false }),
    closedAt: epoch("closed_at"),
  },
  {
    uniques: [uniqueIndex("ux_issues_tenant_project_number", ["tenant", "projectId", "number"])],
    indexes: [
      { name: "ix_issues_project", properties: ["projectId"] },
      { name: "ix_issues_session", properties: ["sessionId"] },
    ],
  },
);

export const IssueLabelEntity: EntitySchema<any> = table(
  "IssueLabel",
  "issue_labels",
  {
    issueId: text("issue_id", { primary: true }),
    label: text("label", { primary: true }),
  },
  { indexes: [{ name: "ix_issue_labels_label", properties: ["label"] }] },
);

export const IssueEventEntity: EntitySchema<any> = table(
  "IssueEvent",
  "issue_events",
  {
    id: text("id", { primary: true }),
    issueId: text("issue_id"),
    seq: integer("seq"),
    kind: text("kind"),
    actorKind: text("actor_kind"),
    actorRef: text("actor_ref"),
    data: json("data", { nullable: true }),
    createdAt: epoch("created_at", { nullable: false }),
  },
  { uniques: [uniqueIndex("ux_issue_events_issue_seq", ["issueId", "seq"])] },
);

export const IssueLinkEntity: EntitySchema<any> = table(
  "IssueLink",
  "issue_links",
  {
    id: text("id", { primary: true }),
    issueId: text("issue_id"),
    role: text("role"),
    sessionId: text("session_id"),
    turnId: text("turn_id"),
    jobId: nullableText("job_id"),
    agentRef: nullableText("agent_ref"),
    createdAt: epoch("created_at", { nullable: false }),
  },
  {
    uniques: [uniqueIndex("ux_issue_links_issue_role_session_turn", ["issueId", "role", "sessionId", "turnId"])],
    indexes: [{ name: "ix_issue_links_issue", properties: ["issueId"] }],
  },
);

export const MilestoneEntity: EntitySchema<any> = table(
  "Milestone",
  "issue_milestones",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    projectId: text("project_id"),
    title: text("title"),
    state: text("state"),
    createdAt: epoch("created_at", { nullable: false }),
    updatedAt: epoch("updated_at", { nullable: false }),
  },
  { indexes: [{ name: "ix_issue_milestones_project", properties: ["tenant", "projectId"] }] },
);

export const ISSUES_ENTITIES: readonly EntitySchema<any>[] = [IssueEntity, IssueLabelEntity, IssueEventEntity, IssueLinkEntity, MilestoneEntity];

export const ISSUES_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  Issue: { entity: IssueEntity, fields: Object.keys(newIssue({ tenant: "t", projectId: "p", title: "n", createdByKind: "person", createdByRef: "a" })) },
  Milestone: { entity: MilestoneEntity, fields: Object.keys(newMilestone({ tenant: "t", projectId: "p", title: "n" })) },
  IssueLabel: { entity: IssueLabelEntity, fields: Object.keys(newIssueLabel({ issueId: "i", label: "l" })) },
  IssueLink: { entity: IssueLinkEntity, fields: Object.keys(newIssueLink({ issueId: "i", role: "origin", sessionId: "s", turnId: "t" })) },
  IssueEvent: { entity: IssueEventEntity, fields: Object.keys(newIssueEvent({ issueId: "i", kind: "created", actorKind: "person", actorRef: "a" })) },
};
