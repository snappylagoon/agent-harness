import { describe, expect, test } from "bun:test";

import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import {
  DEFAULT_TENANT,
  MemoryOrigin,
  SessionConfigSchema,
  SessionFeedbackAttributionSchema,
  SessionRating,
  SessionTurnState,
  SessionRuntimeSchema,
  newSession,
  newSessionMemory,
  newSessionTurn,
  sessionConfigCollectsFeedback,
  sessionConfigOverriddenBy,
  sessionFeedbackRate,
  sessionMemoryBare,
  sessionTurnCancelling,
  sessionTurnStateHeld,
  sessionTurnStateOf,
  sessionTurnStateTerminal,
} from "@agent-harness/sessions/records/index";
import type { SessionFeedback } from "@agent-harness/sessions/records/index";

describe("session records", () => {
  test("a session starts active in the default tenant, untitled, with no title run", () => {
    const session = newSession({ agentRef: "a", sessionType: "chat", ownerId: "u" });
    expect(session.tenant).toBe(DEFAULT_TENANT);
    expect(session).toMatchObject({ title: null, titleRunId: null });
  });

  test("a turn state is terminal unless it runs or waits", () => {
    expect(sessionTurnStateTerminal(SessionTurnState.Pending)).toBe(false);
    expect(sessionTurnStateTerminal(SessionTurnState.AwaitingTool)).toBe(false);
    expect(sessionTurnStateTerminal(SessionTurnState.TimedOut)).toBe(true);
    expect(sessionTurnStateHeld(SessionTurnState.AwaitingApproval)).toBe(true);
    expect(sessionTurnStateHeld(SessionTurnState.AwaitingInput)).toBe(false);
    expect(sessionTurnStateOf(AiTurnOutcome.Completed)).toBe(SessionTurnState.FinalAnswer);
    expect(sessionTurnStateOf(AiTurnOutcome.Suspended)).toBe(SessionTurnState.AwaitingInput);
  });

  test("cancelling needs a cancel asked for and a turn not yet ended", () => {
    const turn = newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 0 });
    expect(sessionTurnCancelling(turn)).toBe(false);
    turn.cancelRequestedAt = new Date();
    expect(sessionTurnCancelling(turn)).toBe(true);
    turn.state = SessionTurnState.Canceled;
    expect(sessionTurnCancelling(turn)).toBe(false);
  });

  test("re-rating with the same value touches nothing, a different one updates in place", () => {
    const feedback: SessionFeedback = {
      reviewedBy: "u",
      rating: SessionRating.Good,
      trust: "verified",
      surface: "portal",
      comment: null,
      createdAt: null,
      updatedAt: null,
    };
    const same = SessionFeedbackAttributionSchema.parse({ trust: "verified", surface: "portal" });
    const at = new Date();
    expect(sessionFeedbackRate(feedback, SessionRating.Good, null, same, at)).toBe(false);
    expect(feedback.updatedAt).toBeNull();
    expect(sessionFeedbackRate(feedback, SessionRating.Bad, "no", same, at)).toBe(true);
    expect(feedback.comment).toBe("no");
    expect(feedback.updatedAt).toBe(at);
    expect(sessionFeedbackRate(feedback, SessionRating.Bad, null, same, at)).toBe(true);
    expect(feedback.comment).toBeNull();
    expect(sessionFeedbackRate(feedback, SessionRating.Bad, null, same, at, { preferredResponse: "better", score: 85, flagged: true })).toBe(true);
    expect(feedback.preferredResponse).toBe("better");
    expect(feedback.score).toBe(85);
    expect(feedback.flagged).toBe(true);
    expect(sessionFeedbackRate(feedback, SessionRating.Bad, null, same, at, { preferredResponse: "better", score: 85, flagged: true })).toBe(false);
  });

  test("an attribution refuses a missing trust and an empty surface", () => {
    expect(() => SessionFeedbackAttributionSchema.parse({ surface: "portal" })).toThrow();
    expect(() => SessionFeedbackAttributionSchema.parse({ trust: "claimed", surface: "" })).toThrow();
  });

  test("a bare memory is a copy that changes no row", () => {
    const memory = newSessionMemory({
      sessionId: "s",
      timelineId: "t",
      sourceTurnId: "u",
      kind: "fact",
      statement: "x",
      tenant: "default",
      agentRef: "a",
      sessionType: "chat",
      ownerId: "o",
    });
    const bare = sessionMemoryBare(memory);
    bare.tags = ["changed"];
    expect(memory.tags).toEqual([]);
    expect(memory.origin).toBe(MemoryOrigin.Extracted);
  });
});

describe("session settings", () => {
  test("a sparse config drops nulls and refuses what it does not know", () => {
    const config = SessionConfigSchema.parse({ limits: { maxTurns: null, maxCostUsd: 2 } });
    expect(config.limits).toEqual({ maxCostUsd: 2 });
    expect(() => SessionConfigSchema.parse({ nope: 1 })).toThrow();
    expect(() => SessionConfigSchema.parse({ limits: { maxTurns: 0 } })).toThrow();
    expect(() => SessionConfigSchema.parse({ limits: { maxOutputTokens: 200_000 } })).toThrow();
  });

  test("a layer over another overrides only the fields it sets, down through the groups", () => {
    const base = SessionConfigSchema.parse({
      operations: { memory: { enabled: true, operations: { recall: { enabled: true, options: { candidates: 10 } } } } },
      limits: { maxTurns: 5 },
    });
    const over = SessionConfigSchema.parse({
      operations: { memory: { operations: { recall: { options: { candidates: 3 } } } } },
    });
    const effective = sessionConfigOverriddenBy(base, over);
    expect(effective.operations?.memory?.enabled).toBe(true);
    expect(effective.operations?.memory?.operations?.recall).toEqual({ enabled: true, options: { candidates: 3 } });
    expect(effective.limits).toEqual({ maxTurns: 5 });
    expect(sessionConfigOverriddenBy(base, null)).toBe(base);
  });

  test("feedback is off unless a layer says so", () => {
    expect(sessionConfigCollectsFeedback(SessionConfigSchema.parse({}))).toBe(false);
    expect(sessionConfigCollectsFeedback(SessionConfigSchema.parse({ feedback: { collect: true } }))).toBe(true);
  });

  test("a runtime needs a graph and names no harness by default", () => {
    expect(SessionRuntimeSchema.parse({ graph: "chat" })).toEqual({ graph: "chat", harness: null });
    expect(() => SessionRuntimeSchema.parse({ graph: "" })).toThrow();
  });
});
