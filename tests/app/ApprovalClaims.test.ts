import { expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ClaimKind, approvalCards, claimState } from "@agent-harness/app/features/approvals/Approvals";

test("the inbox wins over the same waiting turn without hiding a sibling with the same ask ID", () => {
  const common = { askId: "a", tool: "bash", input: {}, title: "", description: "" };
  const raised = { ...common, id: "stored", raisedTurnId: "turn", rootSessionId: "lead", raisedSessionId: "first",
    path: ["lead", "first"], createdAt: new Date().toISOString(), expiresAt: null, claimedBy: null, claimExpiresAt: null };
  const waiting = ["first", "second"].map(sessionId => ({ ...common, sessionId, turnId: "turn",
    turnState: "awaiting_approval" as const, kind: "approval" as const }));
  expect(approvalCards([raised], waiting).map(card => card.decision)).toEqual([
    { sessionId: "lead", raisedSessionId: "first", turnId: "turn", askId: "a" },
    { sessionId: "second", turnId: "turn", askId: "a" },
  ]);
});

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
