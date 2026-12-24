import { describe, expect, spyOn, test } from "bun:test";

import { AiAgentContextSchema, AiTurnSpendSchema, aiAgentContextAppended, aiAgentContextWithTurn } from "@agent-harness/agent/records/Context";
import { ModelInputSchema } from "@agent-harness/agent/records/ModelInput";
import { AiRole } from "@agent-harness/core/Messages";
import { asking, assistant, contextOf, user } from "./support";

// A context that is valid already needs no new parse of its messages when one message is appended or only the spend
// of the turn changes. The full parse of the transcript (the model input schema) ran twice for each change.
function fullParses<T>(work: () => T): { readonly result: T; readonly parses: number } {
  const spy = spyOn(ModelInputSchema, "safeParse");
  try {
    const result = work();
    return { result, parses: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

const base = (): ReturnType<typeof contextOf> => contextOf([user("u1"), asking("a1", { c1: "lookup" })], 2);
const answered = { id: "t1", role: AiRole.TOOL, content: [{ kind: "tool_result" as const, toolUseId: "c1", output: "done", isError: false }], caller: null };

describe("context changes of one message or of the spend", () => {
  test.each([
    ["a tool result", base, answered],
    ["an assistant text", () => contextOf([user("u1")]), assistant("a2")],
  ])("append %s: no full parse, same context as the full parse", (_name, make, message) => {
    const context = make();
    const { result, parses } = fullParses(() => aiAgentContextAppended(context, message as never));
    const turn = { ...context.turn, messages: [...context.turn.messages, message] };
    expect(result).toEqual(AiAgentContextSchema.parse({ ...context, messages: [...context.messages, message], turn }));
    expect(parses).toBe(0);
  });

  test("append of a tool result that answers no call is refused", () => {
    const stray = { ...answered, content: [{ kind: "tool_result" as const, toolUseId: "nope", output: "x", isError: false }] };
    expect(() => aiAgentContextAppended(base(), stray as never)).toThrow();
  });

  test("a change of the spend: no full parse, same context as the full parse", () => {
    const context = base();
    const spend = AiTurnSpendSchema.parse({ steps: 3 });
    const { result, parses } = fullParses(() => aiAgentContextWithTurn(context, { spend }));
    expect(result).toEqual(AiAgentContextSchema.parse({ ...context, turn: { ...context.turn, spend } }));
    expect(parses).toBe(0);
  });

  test("a bad spend is refused", () => {
    expect(() => aiAgentContextWithTurn(base(), { spend: { steps: -1 } as never })).toThrow();
  });
});
