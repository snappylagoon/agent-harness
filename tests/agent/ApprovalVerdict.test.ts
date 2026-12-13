import { describe, expect, test } from "bun:test";

import { AiAnswerSchema, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped } from "@agent-harness/core/ask/index";
import type { AiHeld } from "@agent-harness/core/ask/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiApprovalVerdictKind, approvalDenialOf, approvalVerdictOfHeld } from "@agent-harness/agent/tools/ApprovalVerdict";

const AT = new Date(Date.UTC(2026, 0, 1));
const answered = (fields: object): AiHeld => new AiHoldAnswered(AiAnswerSchema.parse({ askId: "approve:t", by: "ana", at: AT, ...fields }));

// One table for both users of the decision: the graph's Approval node and the CLI harness host (harness/Host.approve).
describe("the verdict of one approval hold, and the denial it means", () => {
  const table: readonly { name: string; held: AiHeld; kind: AiApprovalVerdictKind; denial: [string, string, string] | null }[] = [
    { name: "a yes", held: answered({ approved: true }), kind: AiApprovalVerdictKind.Approved, denial: null },
    {
      name: "a no with a reason",
      held: answered({ approved: false, reason: "too risky" }),
      kind: AiApprovalVerdictKind.Declined,
      denial: ["ana", "too risky", AiErrorCode.ApprovalDenied],
    },
    {
      name: "a no without one",
      held: answered({ approved: false }),
      kind: AiApprovalVerdictKind.Declined,
      denial: ["ana", "the call was not approved", AiErrorCode.ApprovalDenied],
    },
    {
      name: "a deadline",
      held: new AiHoldExpired(30),
      kind: AiApprovalVerdictKind.TimedOut,
      denial: ["timeout", "nobody answered in 30 s", AiErrorCode.ApprovalTimeout],
    },
    {
      name: "a broken hold",
      held: new AiHoldBroke(new Error("socket closed")),
      kind: AiApprovalVerdictKind.ApproverFailed,
      denial: ["approver", "the approval hold failed: socket closed", AiErrorCode.ApproverFailed],
    },
    { name: "a cancel", held: new AiHoldStopped(), kind: AiApprovalVerdictKind.Canceled, denial: null },
  ];
  for (const { name, held, kind, denial } of table) {
    test(name, () => {
      const verdict = approvalVerdictOfHeld(held);
      expect(verdict.kind).toBe(kind);
      if (verdict.kind !== AiApprovalVerdictKind.Approved && verdict.kind !== AiApprovalVerdictKind.Canceled) {
        const { by, reason, code } = approvalDenialOf(verdict);
        expect([by, reason, code]).toEqual(denial as string[]);
      }
    });
  }
});
