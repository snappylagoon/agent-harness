import { expect, test } from "bun:test";
import { selfEditSourceFailureCode, SelfEditSourceFailureCode as C } from "../../scripts/selfedit/Source";

test.each([
  [new Error("self_edit_original_delegate_unavailable"), C.DelegateUnavailable],
  [new Error("self_edit_original_tool_unavailable"), C.ToolUnavailable],
  [new Error("self_edit_original_tool_denied"), C.ToolDenied],
  [new Error("self_edit_original_tool_not_loaded"), C.ToolNotLoaded],
  [new Error("self_edit_original_tool_unserved"), C.ToolUnserved],
  [new Error("self_edit_original_tool_needs_approval"), C.ToolNeedsApproval],
  [new Error("Actual parent invocation is unavailable for delegation"), C.ParentInvocationUnavailable],
  [new Error("Configured parent delegate differs"), C.DelegateBindingRefused],
  [new Error("Delegation must name its committed running parent call"), C.ParentCallUncommitted],
  [new Error("Stale or unauthorized self-edit run"), C.ChildFenceStale],
  [new Error("Job workspace receipt differs"), C.ChildWorkspaceRefused],
  [new Error("Job parent/project/issue identity is unresolved"), C.ChildProvenanceRefused],
  [new Error("synthetic_private_canary"), C.DriverRefused],
  [new Error("self_edit_synthetic_private_canary"), C.DriverRefused],
  [{ code: "synthetic_private_canary" }, C.DriverRefused],
])("Source refusal maps only an exact owner-defined constant (%#)", (error, expected) => {
  expect(selfEditSourceFailureCode(error)).toBe(expected as typeof C.DriverRefused);
});
