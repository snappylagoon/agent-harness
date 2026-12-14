import { expect, test } from "bun:test";
import { SELF_EDIT_USAGE_MAX_PARENTS, SelfEditUsageRole, selfEditUsageProvenanceSchema } from "@agent-harness/core";

const parent = { attempt: 1, parentTurnId: "parent", startAttempt: 1, worker: "worker", process: { pid: 1, createdAt: "1" } };
const binding = { childSessionId: "child", childTurnId: "child-turn", parentTurnId: "parent", parentCallId: "call", projectId: "project", workspaceId: "workspace", issueId: "issue" };
const history = { parents: [parent], children: [{ attempt: 1, role: SelfEditUsageRole.Builder, binding }] };

test("private usage contract keeps parent and child provenance, including final-review role", () => {
  expect(selfEditUsageProvenanceSchema.parse(history)).toEqual(history);
  expect(selfEditUsageProvenanceSchema.safeParse({ ...history, children: [{ attempt: 1, role: SelfEditUsageRole.FinalReviewer, binding }] }).success).toBe(true);
});

test.each(["legacy", "unknown_field", "missing_birth", "unknown_role", "parent_limit"])("usage schema refuses %s rather than guessing history", kind => {
  let input: unknown = history;
  if (kind === "legacy") input = undefined;
  if (kind === "unknown_field") input = { ...history, costUsd: "0" };
  if (kind === "missing_birth") input = { ...history, parents: [{ ...parent, process: { pid: 1 } }] };
  if (kind === "unknown_role") input = { ...history, children: [{ ...history.children[0], role: "other" }] };
  if (kind === "parent_limit") input = { ...history, parents: Array.from({ length: SELF_EDIT_USAGE_MAX_PARENTS + 1 }, () => parent) };
  expect(selfEditUsageProvenanceSchema.safeParse(input).success).toBe(false);
});
