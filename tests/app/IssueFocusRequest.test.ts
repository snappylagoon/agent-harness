import { describe, expect, test } from "bun:test";

import { IDLE_ISSUE_FOCUS, IssueFocusEventKind, IssueFocusPhase, linkedIssueRef, reduceIssueFocus } from "@agent-harness/app/features/issues/IssueFocusRequest";
import type { IssueFocusEvent, IssueFocusState } from "@agent-harness/app/features/issues/IssueFocusRequest";

const a = linkedIssueRef(41);
const b = linkedIssueRef(37);
const pending = (projectId: string, ref = a): IssueFocusState => ({ phase: IssueFocusPhase.Pending, projectId, ref });
const requested = (projectId: string, ref = a): IssueFocusEvent => ({ kind: IssueFocusEventKind.Requested, projectId, ref });
const taken = (projectId: string): IssueFocusEvent => ({ kind: IssueFocusEventKind.Taken, projectId });

describe("the issue focus request", () => {
  test.each<[string, IssueFocusState, IssueFocusEvent, IssueFocusState]>([
    ["idle, requested", IDLE_ISSUE_FOCUS, requested("p1"), pending("p1")],
    ["pending, requested again", pending("p1"), requested("p2", b), pending("p2", b)],
    ["idle, taken", IDLE_ISSUE_FOCUS, taken("p1"), IDLE_ISSUE_FOCUS],
    ["pending, taken by its project", pending("p1"), taken("p1"), IDLE_ISSUE_FOCUS],
    ["pending, taken by another project (stale)", pending("p1"), taken("p2"), pending("p1")],
    ["pending, dismissed", pending("p1"), { kind: IssueFocusEventKind.Dismissed }, IDLE_ISSUE_FOCUS],
    ["idle, dismissed", IDLE_ISSUE_FOCUS, { kind: IssueFocusEventKind.Dismissed }, IDLE_ISSUE_FOCUS],
  ])("%s", (_name, state, event, expected) => {
    expect(reduceIssueFocus(state, event)).toEqual(expected);
  });

  test("a linked issue number gives the GitHub style ref", () => {
    expect(a).toEqual({ provider: "github", id: "41", key: "#41" });
  });
});
