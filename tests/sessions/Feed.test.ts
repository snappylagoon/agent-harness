import { describe, expect, spyOn, test } from "bun:test";

import { WITHHELD, pause, screenedLine } from "@agent-harness/sessions/services/SessionFeed";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { END, type FeedLine, feedLineOf, marker, seqOf } from "@agent-harness/sessions/Feed";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";
import { TURN_STATES } from "@agent-harness/protocol/wire/Views";

test("pause removes its abort listener when the wait ends", async () => {
  const controller = new AbortController();
  const added = spyOn(controller.signal, "addEventListener");
  const removed = spyOn(controller.signal, "removeEventListener");
  await pause(0.001, controller.signal);
  expect(added).toHaveBeenCalledTimes(1);
  expect(removed).toHaveBeenCalledTimes(1);
});

test("pause ends at once on abort", async () => {
  const controller = new AbortController();
  const waiting = pause(60, controller.signal);
  controller.abort();
  await waiting;
});

const hide = (text: string): string => text.replaceAll("alice@example.com", "[hidden]");
const toolResult = (output: string) => ({ v: 1, c: "commit", e: { kind: "tool.result", seq: 3, call: { name: "t", result: { output }, error: null } } });

describe("a tool result in the feed", () => {
  test("is shown through the screen", () => {
    expect(screenedLine(toolResult("mail alice@example.com"), hide).e["call"]).toMatchObject({ result: { output: "mail [hidden]" } });
  });

  test("is withheld when the screen throws", () => {
    const broken = (): string => {
      throw new Error("down");
    };
    expect(screenedLine(toolResult("secret"), broken).e["call"]).toMatchObject({ result: { output: WITHHELD } });
  });

  test("is shown as stored with no screen, and other lines never change", () => {
    const line = toolResult("mail alice@example.com");
    expect(screenedLine(line, null)).toBe(line);
    const other = { v: 1, c: "commit", e: { kind: "model.response", text: "alice@example.com" } };
    expect(screenedLine(other, hide)).toBe(other);
  });
});

describe("feedLineOf: turn.ended speaks the turn states", () => {
  const ended = (state: unknown, exhaustedBy: unknown = null): FeedLine => ({ v: 1, c: "observe", e: { kind: AiAgentEventKind.TurnEnded, seq: 4, state, exhaustedBy } });
  const rows: [string, unknown, unknown, string][] = [
    ["completed", AiTurnOutcome.Completed, null, SessionTurnState.FinalAnswer],
    ["exhausted", AiTurnOutcome.Exhausted, AiBudgetDimension.Steps, SessionTurnState.Exhausted],
    ["failed", AiTurnOutcome.Failed, null, SessionTurnState.Failed],
    ["canceled", AiTurnOutcome.Canceled, null, SessionTurnState.Canceled],
    ["suspended", AiTurnOutcome.Suspended, null, SessionTurnState.AwaitingInput],
    ["time limit", AiTurnOutcome.Exhausted, AiBudgetDimension.Seconds, SessionTurnState.TimedOut],
  ];
  test.each(rows)("%s", (_name, outcome, by, expected) => {
    expect(feedLineOf(ended(outcome, by)).e["state"]).toBe(expected);
  });

  test("every outcome gives a word of TURN_STATES", () => {
    for (const outcome of Object.values(AiTurnOutcome)) {
      expect(TURN_STATES).toContain(feedLineOf(ended(outcome)).e["state"] as string);
    }
  });

  test("an unknown word, a turn state and another line stay as they are", () => {
    const unknown = ended("odd");
    const known = ended(SessionTurnState.FinalAnswer);
    const other: FeedLine = { v: 1, c: "commit", e: { kind: "tool.result", state: "completed" } };
    expect(feedLineOf(unknown)).toBe(unknown);
    expect(feedLineOf(known)).toBe(known);
    expect(feedLineOf(other)).toBe(other);
  });

  test("the stored line is not changed", () => {
    const line = ended(AiTurnOutcome.Completed);
    feedLineOf(line);
    expect(line.e["state"]).toBe(AiTurnOutcome.Completed);
  });

  test("a marker keeps the seq of the last event", () => {
    expect(marker(END, { state: "final_answer", seq: 4 }).e["seq"]).toBe(seqOf(ended("x")));
  });
});
