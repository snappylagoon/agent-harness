import { expect, test } from "bun:test";
import { requestOf } from "@agent-harness/app/features/notifications/SelfEditApproval";

test("approval card keeps exact decimal cost and identifies an active-parent snapshot", () => {
  expect(requestOf({ approval_id: "approval", sha: "sha", cost_usd: "9007199254740993.000000000000000001", cost_as_of: { parent_turn_id: "parent", parent_seq: 17, turn_count: 5 } })).toMatchObject({
    costUsd: "9007199254740993.000000000000000001", costIsSnapshot: true,
  });
});

test.each([undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -1])("approval cost %s never becomes a zero-cost card", cost_usd => {
  expect(requestOf({ approval_id: "approval", sha: "sha", cost_usd })).toBeNull();
});
