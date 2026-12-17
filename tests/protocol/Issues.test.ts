import { expect, test } from "bun:test";

import { METHOD_LIST, Scope } from "@agent-harness/protocol";

import { IssueActorKind, IssueCloseReason, IssueEventKind, IssueLinkRole, IssueState } from "@agent-harness/core/Issues";
import { ISSUE_ACTOR_KINDS, ISSUE_CLOSE_REASONS, ISSUE_EVENT_KINDS, ISSUE_LINK_ROLES, ISSUE_STATES } from "@agent-harness/protocol/wire/Issues";

// The contract imports no other package, so it spells the issue vocabularies once; the core's tables are their home.

test.each([
  ["issue states", ISSUE_STATES, IssueState],
  ["close reasons", ISSUE_CLOSE_REASONS, IssueCloseReason],
  ["actor kinds", ISSUE_ACTOR_KINDS, IssueActorKind],
  ["event kinds", ISSUE_EVENT_KINDS, IssueEventKind],
  ["link roles", ISSUE_LINK_ROLES, IssueLinkRole],
])("the wire's %s are the core's", (_name, wire, core) => {
  expect([...wire].sort()).toEqual(Object.values(core).sort());
});

test.each([
  ["issues.create", "POST", "/api/v1/harness/issues", Scope.IssuesWrite],
  ["issues.get", "GET", "/api/v1/harness/issues/{issue_id}", Scope.IssuesRead],
  ["issues.list", "GET", "/api/v1/harness/issues", Scope.IssuesRead],
  ["issues.update", "PATCH", "/api/v1/harness/issues/{issue_id}", Scope.IssuesWrite],
  ["issues.comment", "POST", "/api/v1/harness/issues/{issue_id}/comments", Scope.IssuesWrite],
  ["issues.events", "GET", "/api/v1/harness/issues/{issue_id}/events", Scope.IssuesRead],
])("%s is %s %s under %s", (method, verb, route, scope) => {
  const found = METHOD_LIST.find((one) => one.method === method);
  expect(found).toMatchObject({ scope, rest: { verb, route } });
});

test("issues.update takes the compare-and-set token and refuses an unknown field", () => {
  const update = METHOD_LIST.find((one) => one.method === "issues.update")!;
  expect(update.params.safeParse({ issue_id: "i", state: "closed", close_reason: "completed", expected_updated_at: "2026-01-01T00:00:00.000Z" }).success).toBe(true);
  expect(update.params.safeParse({ issue_id: "i", state: "done" }).success).toBe(false);
  expect(update.params.safeParse({ issue_id: "i", nope: 1 }).success).toBe(false);
  expect(update.errors).toEqual(expect.arrayContaining(["issue_not_found", "issue_transition_invalid", "issue_conflict"]));
});
