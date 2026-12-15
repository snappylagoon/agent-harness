import { expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ClaimKind, claimState } from "@agent-harness/app/features/approvals/Approvals";

// An approval claim is advisory: the state shows who holds the ask, it never blocks the answer.
test.each([
  [null, "me", { kind: ClaimKind.Unclaimed }],
  [undefined, "me", { kind: ClaimKind.Unclaimed }],
  ["me", "me", { kind: ClaimKind.ClaimedByMe }],
  ["ada", "me", { kind: ClaimKind.ClaimedByOther, by: "ada" }],
  ["ada", null, { kind: ClaimKind.ClaimedByOther, by: "ada" }],
] as const)("claim by %s seen by %s", (holder, me, expected) => {
  expect(claimState(holder, me)).toEqual(expected);
});

test("the demo has an empty inbox, and a claim on an unknown ask is refused", async () => {
  const { client } = createDemoBackend({ validate: true });
  expect((await client.approvals.inbox({})).items).toEqual([]);
  await expect(client.approvals.claim({ approvalId: "nope" })).rejects.toThrow();
});
