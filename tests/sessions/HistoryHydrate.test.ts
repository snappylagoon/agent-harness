import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { WINDOW_STEP_TURNS, estimatedTokens, fitHistory, fittedTurns } from "@agent-harness/sessions/Context";
import type { HistoryOptions } from "@agent-harness/sessions/Context";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import { hydrate, hydrateTurns } from "@agent-harness/sessions/Hydrate";
import {
  HistoryStrategy,
  SessionTurnState,
  newSessionTurn,
  sessionMessageOf,
} from "@agent-harness/sessions/records/index";
import type { SessionMessage, SessionTurn } from "@agent-harness/sessions/records/index";

function ended(id: string, depth: number): SessionTurn {
  return newSessionTurn({ id, sessionId: "s", originTimelineId: "t", depth, state: SessionTurnState.FinalAnswer });
}

function stored(turnId: string, sequence: number, id: string, text = id): SessionMessage {
  return sessionMessageOf(turnId, sequence, aiMessageFromText(AiRole.USER, text, { id }));
}

describe("hydrate", () => {
  test("hands every stored message back in turn then sequence order, unchanged", () => {
    const turns = [ended("t1", 0), ended("t2", 1)];
    const messages = [stored("t2", 1, "d"), stored("t1", 1, "b"), stored("t2", 0, "c"), stored("t1", 0, "a")];
    const history = hydrate(turns, messages);
    expect(history.map((message) => message.id)).toEqual(["a", "b", "c", "d"]);
    expect(history[0]).toBe(messages[3]?.message as never);
  });

  test("refuses a history with a turn that has not ended", () => {
    const running = newSessionTurn({ id: "t1", sessionId: "s", originTimelineId: "t", depth: 0 });
    expect(() => hydrate([running], [])).toThrow(SessionConflict);
    try {
      hydrate([running], []);
    } catch (error) {
      expect((error as SessionConflict).code).toBe("turn_in_flight");
    }
  });

  test("refuses a turn missing a message", () => {
    const turns = [ended("t1", 0)];
    expect(() => hydrateTurns(turns, [stored("t1", 0, "a"), stored("t1", 2, "c")])).toThrow(/missing a message/);
    expect(() => hydrateTurns(turns, [stored("t1", 1, "b")])).toThrow(/missing a message/);
  });

  test("refuses a message id that appears twice", () => {
    const turns = [ended("t1", 0), ended("t2", 1)];
    try {
      hydrateTurns(turns, [stored("t1", 0, "a"), stored("t2", 0, "a")]);
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as SessionConflict).code).toBe("history_ambiguous");
    }
  });
});

describe("fit history", () => {
  const big = "x".repeat(400);
  const turns: [SessionTurn, AiMessage[]][] = [
    [ended("t1", 0), [aiMessageFromText(AiRole.USER, big, { id: "a" })]],
    [ended("t2", 1), [aiMessageFromText(AiRole.USER, big, { id: "b" })]],
    [ended("t3", 2), [aiMessageFromText(AiRole.USER, big, { id: "c" })]],
  ];

  test("without a window nothing is dropped", () => {
    const history: HistoryOptions = { strategy: HistoryStrategy.Summarize };
    expect(fitHistory(turns, history)).toHaveLength(3);
    expect(fitHistory(turns, {})).toHaveLength(3);
  });

  test("a window drops the earliest whole turns until what is left fits, in steps", () => {
    // t1 alone must go (250 tokens fit two turns), and the cut rounds up to the step
    const kept = fittedTurns(turns, { strategy: HistoryStrategy.Window, window_tokens: 250 });
    expect(kept.map(([turn]) => turn.id)).toEqual(["t3"]);
  });

  describe("the window cut moves in steps", () => {
    const many = (count: number): [SessionTurn, AiMessage[]][] =>
      Array.from({ length: count }, (_, index) => [
        ended(`t${index}`, index),
        [aiMessageFromText(AiRole.USER, "x".repeat(40), { id: `m${index}` })],
      ]);
    // each turn is 10 or so tokens: a window of 5 turns
    const history: HistoryOptions = { strategy: HistoryStrategy.Window, window_tokens: 5 * estimatedTokens(aiMessageFromText(AiRole.USER, "x".repeat(40))) };
    const firstKept = (count: number): number => {
      const kept = fittedTurns(many(count), history);
      return Number(kept[0]?.[0].id.slice(1)) ;
    };

    test.each([
      [1, 0],
      [5, 0],
      [6, 4],
      [8, 4],
      [9, 4],
      [10, 8],
      [13, 8],
      [14, 12],
    ])("%i turns: the first kept turn is %i", (count, first) => {
      expect(firstKept(count)).toBe(first);
    });

    test("the cut of N+1 turns is the cut of N, except at a step boundary; the window still fits", () => {
      const cuts = Array.from({ length: 30 }, (_, index) => firstKept(index + 1));
      const moves = cuts.flatMap((cut, index) => (index > 0 && cut !== cuts[index - 1] ? [cut] : []));
      expect(moves.every((cut) => cut % WINDOW_STEP_TURNS === 0)).toBe(true);
      expect(moves.length).toBeLessThanOrEqual(Math.ceil(30 / WINDOW_STEP_TURNS));
      expect(cuts.every((cut, index) => index + 1 - cut >= 1)).toBe(true);
      const size = estimatedTokens(aiMessageFromText(AiRole.USER, "x".repeat(40)));
      expect(cuts.every((cut, index) => (index + 1 - cut) * size <= 5 * size)).toBe(true);
    });
  });

  test("a window never drops the last turn", () => {
    const kept = fittedTurns(turns, { strategy: HistoryStrategy.Window, window_tokens: 1 });
    expect(kept.map(([turn]) => turn.id)).toEqual(["t3"]);
  });
});

type AiMessage = ReturnType<typeof aiMessageFromText>;
