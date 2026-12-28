import { describe, expect, test } from "bun:test";

import { planCompaction, type CompactionPlanInput } from "@agent-harness/agent/default/compaction/Plan";
import { AiMessageSchema, AiRole, type AiMessage } from "@agent-harness/core";

const message = (id: string, role: AiRole, content: unknown[]): AiMessage => AiMessageSchema.parse({ id, role: role.value, content });
const user = (id: string): AiMessage => message(id, AiRole.USER, [{ kind: "text", text: id }]);
const answer = (id: string): AiMessage => message(id, AiRole.ASSISTANT, [{ kind: "text", text: id }]);
const batch = (id: string): AiMessage[] => [
  message(`${id}c`, AiRole.ASSISTANT, [{ kind: "tool_use", toolUseId: id, name: "read", input: {} }]),
  message(`${id}r`, AiRole.TOOL, [{ kind: "tool_result", toolUseId: id, output: id }]),
];

const done = { turnId: "a", messages: [user("a1"), ...batch("a2"), answer("a3")] };
const live = { turnId: "b", messages: [user("b1"), ...batch("b2"), ...batch("b3"), ...batch("b4")] };

/** Every message counts 10 tokens. */
const plan = (input: Partial<CompactionPlanInput>) =>
  planCompaction({
    turns: [done, live],
    runningTurnId: "b",
    summaries: new Map(),
    compactedThrough: null,
    recentTokens: 40,
    longTurnTokens: 30,
    counter: (messages) => messages.length * 10,
    ...input,
  });

const ids = (messages: readonly AiMessage[]) => messages.map((one) => one.id);

describe("recent content", () => {
  test.each([
    [0, ["b4c", "b4r"]],
    [30, ["b4c", "b4r"]],
    [40, ["b3c", "b3r", "b4c", "b4r"]],
    [70, ["a3", "b2c", "b2r", "b3c", "b3r", "b4c", "b4r"]],
  ])("%d tokens keeps %j", (recentTokens, kept) => {
    const made = plan({ recentTokens });
    expect(ids(made.recent)).toEqual(kept);
    expect(made.currentRequest?.id).toBe("b1");
  });

  test("everything fits: nothing is old", () => {
    expect(plan({ recentTokens: 1_000 })).toMatchObject({ oldTurns: [], summaryCalls: [] });
  });
});

describe("old turns and summary calls", () => {
  const calls = (input: Partial<CompactionPlanInput>) =>
    plan(input).summaryCalls.map((call) => [call.turnId, ids(call.messages).join(" "), call.previousThroughMessageId, call.throughMessageId]);
  const whole = ["a", "a1 a2c a2r a3", null, null];
  const older = ["b", "b1 b2c b2r", null, "b2r"];
  const stored = (turnId: string, throughMessageId: string | null) => new Map([[turnId, { throughMessageId }]]);

  test("the older part of the running turn is old", () => {
    expect(plan({}).oldTurns.map((turn) => [turn.turnId, turn.first.id, turn.last.id, turn.long])).toEqual([
      ["a", "a1", "a3", true],
      ["b", "b2c", "b2r", true],
    ]);
  });

  test.each([
    ["nothing stored", {}, [whole, older]],
    ["short turns", { longTurnTokens: 1_000 }, []],
    ["a whole summary", { summaries: stored("a", null) }, [older]],
    ["a running turn covered up to the cut", { summaries: stored("b", "b2r") }, [whole]],
    ["a running turn with new steps", { summaries: stored("b", "b2r"), recentTokens: 20 }, [whole, ["b", "b3c b3r", "b2r", "b3r"]]],
    ["a finished turn that was covered in part", { summaries: stored("a", "a2r") }, [["a", "a3", "a2r", null], older]],
    ["a finished turn cut in the middle is summarised whole", { recentTokens: 70 }, [whole]],
  ])("%s", (_name, input, expected) => {
    expect(calls(input)).toEqual(expected);
  });

  test("what the previous block covers is neither old nor recent", () => {
    const made = plan({ compactedThrough: "b2r", recentTokens: 20 });
    expect(made.oldTurns.map((turn) => [turn.turnId, ids(turn.messages)])).toEqual([["b", ["b3c", "b3r"]]]);
    expect(ids(made.recent)).toEqual(["b4c", "b4r"]);
  });

  test("with no running turn every turn is finished", () => {
    const made = plan({ runningTurnId: null, turns: [done], recentTokens: 0 });
    expect([made.currentRequest, ids(made.recent)]).toEqual([null, ["a3"]]);
  });
});
