import { describe, expect, test } from "bun:test";

import { SessionApprovalState, newSessionApprovalAsk } from "@agent-harness/sessions/records/ApprovalAsk";
import { askOf } from "@agent-harness/sessions/services/SessionApprovals";

const at = new Date("2026-01-01T00:00:00Z");
const base = { askId: "a", rootSessionId: "r", raisedSessionId: "s", raisedTurnId: "t", path: ["r", "s"], tool: "script___greet", createdAt: at };

describe("askOf maps a stored ask to the wire view", () => {
  test.each([
    ["pending", { toolInput: { name: "x" } }, { state: "pending", answer: null, answeredBy: null, answeredAt: null }],
    ["answered", { toolInput: {}, state: SessionApprovalState.Answered, answer: { approved: true }, answeredBy: "ann", answeredAt: at }, { state: "answered", answer: { approved: true }, answeredBy: "ann", answeredAt: at }],
  ])("%s: the stored toolInput is the view's input", (_name, extra, view) => {
    const view_ = askOf(newSessionApprovalAsk({ ...base, ...extra }));
    expect(view_).toMatchObject({ askId: "a", tool: "script___greet", input: extra.toolInput, ...view });
    expect("toolInput" in view_).toBe(false);
  });
});
