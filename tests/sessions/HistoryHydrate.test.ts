import { describe, expect, test } from "bun:test";

import { AiMessageSchema, AiRole, aiMessageFromText, aiMessageToolResults } from "@agent-harness/core/Messages";
import { WINDOW_STEP_TURNS, estimatedTokens, fitHistory, fittedTurns } from "@agent-harness/sessions/Context";
import type { HistoryOptions } from "@agent-harness/sessions/Context";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import { TURN_ENDED_OPEN_CALL_REASON, hydrate, hydrateTurns } from "@agent-harness/sessions/Hydrate";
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

function asking(turnId: string, sequence: number, ...ids: string[]): SessionMessage {
  const content = ids.map((toolUseId) => ({ kind: "tool_use", toolUseId, name: "note", input: {} }));
  return sessionMessageOf(turnId, sequence, AiMessageSchema.parse({ id: `${turnId}-ask-${sequence}`, role: AiRole.ASSISTANT, content }));
}

function answered(turnId: string, sequence: number, toolUseId: string): SessionMessage {
  const content = [{ kind: "tool_result", toolUseId, output: "done", isError: false }];
  return sessionMessageOf(turnId, sequence, AiMessageSchema.parse({ id: `${turnId}-res-${sequence}`, role: AiRole.TOOL, content }));
}

describe("hydrate closes the open calls of an ended turn", () => {
  test.each([
    ["one open call", ["call_a"], [], ["call_a"]],
    ["every call of a batch open", ["call_a", "call_b", "call_c"], [], ["call_a", "call_b", "call_c"]],
    ["a batch part answered", ["call_a", "call_b", "call_c"], ["call_a"], ["call_b", "call_c"]],
  ])("%s", (_name, asked, done, open) => {
    const turns = [ended("t1", 0)];
    const messages = [stored("t1", 0, "u"), asking("t1", 1, ...asked), ...done.map((id, i) => answered("t1", 2 + i, id))];

    const [[, group]] = hydrateTurns(turns, messages) as [[SessionTurn, AiMessage[]]];

    expect(group).toHaveLength(messages.length + 1);
    const closing = group[group.length - 1]!;
    expect(closing.role).toBe(AiRole.TOOL);
    expect(aiMessageToolResults(closing)).toEqual(
      open.map((toolUseId) => ({ kind: "tool_result", toolUseId, output: TURN_ENDED_OPEN_CALL_REASON, isError: true })),
    );
  });

  test("a turn with no open call is returned unchanged", () => {
    const messages = [stored("t1", 0, "u"), asking("t1", 1, "call_a"), answered("t1", 2, "call_a")];
    const [[, group]] = hydrateTurns([ended("t1", 0)], messages) as [[SessionTurn, AiMessage[]]];
    expect(group).toHaveLength(3);
    expect(group.map((message, index) => message === messages[index]?.message)).toEqual([true, true, true]);
  });

  test("each turn is closed on its own: a later turn never answers an earlier open call", () => {
    const turns = [ended("t1", 0), ended("t2", 1)];
    const messages = [asking("t1", 0, "call_a"), stored("t2", 0, "u2"), answered("t2", 1, "call_a")];

    const [[, first], [, second]] = hydrateTurns(turns, messages) as [[SessionTurn, AiMessage[]], [SessionTurn, AiMessage[]]];

    expect(first).toHaveLength(2);
    expect(aiMessageToolResults(first[1]!).map((result) => result.toolUseId)).toEqual(["call_a"]);
    expect(second).toHaveLength(2);
  });
});

describe("fit history", () => {
  const big = " a".repeat(100);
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

  test("a full history window stops before inspecting older turns", () => {
    const older = [ended("old", 0), []] as [SessionTurn, AiMessage[]];
    Object.defineProperty(older, 1, { get: () => { throw new Error("read outside the window"); } });
    expect(fittedTurns([older, ...turns], { strategy: HistoryStrategy.Window, window_tokens: 104 }).at(-1)?.[0].id).toBe("t3");
  });

  test("a window drops the earliest whole turns until what is left fits, in steps", () => {
    const kept = fittedTurns(turns, { strategy: HistoryStrategy.Window, window_tokens: 250 });
    expect(kept.map(([turn]) => turn.id)).toEqual(["t3"]);
  });

  describe("the window cut moves in steps", () => {
    const many = (count: number): [SessionTurn, AiMessage[]][] =>
      Array.from({ length: count }, (_, index) => [
        ended(`t${index}`, index),
        [aiMessageFromText(AiRole.USER, "x".repeat(40), { id: `m${index}` })],
      ]);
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
