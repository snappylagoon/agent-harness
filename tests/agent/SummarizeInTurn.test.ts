import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { RETRY_AFTER_MESSAGES } from "@agent-harness/agent/default/nodes/Summarize";
import { Summarize } from "@agent-harness/agent/default/nodes/Operations";
import { AiOutcome } from "@agent-harness/agent/engine/Node";
import { aiAgentContextAppended } from "@agent-harness/agent/records/Context";
import { AiSummaryFailedSchema, stepMessage } from "@agent-harness/agent/records/Messages";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { ScriptedGenerator, agentContext, answer, eventsOf, recordingStep, user } from "./EngineSupport";

const long = "word ".repeat(80);
const SUMMARY = answer('{"summary": "what was done so far", "left_out": ""}');

function batch(at: number): AiMessage[] {
  const id = `tu-${at}`;
  return [
    { id: `a${at}`, role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: id, name: "read", input: {} }], caller: null } as AiMessage,
    { id: `r${at}`, role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: id, output: long }] } as unknown as AiMessage,
  ];
}

const withBatches = (context: AiAgentContext, from: number, to: number): AiAgentContext =>
  Array.from({ length: to - from }, (_, index) => batch(from + index)).flat().reduce(aiAgentContextAppended, context);

describe("a long turn is compacted again each time it grows past the limit", () => {
  const node = (): Summarize => new Summarize({ over: 400, keepRecentTurns: 1, keepRecentBatches: 2 });

  test("the second compaction in one turn still happens after the first covered the start of the turn", async () => {
    const first = withBatches(agentContext([user("u1", long)], { turnLength: 1 }), 0, 8);
    const generator = new ScriptedGenerator(SUMMARY, SUMMARY);
    const { step, events } = recordingStep(generator);
    const one = await node().run({ context: first }, step);
    expect(one.outcome).toBe(AiOutcome.Success);
    expect(one.messages).toHaveLength(2);

    const grown = withBatches(one.messages.reduce(aiAgentContextAppended, first), 8, 20);
    const two = await node().run({ context: grown }, step);
    expect(two.messages).toHaveLength(2);
    expect(generator.calls).toBe(2);
    expect(eventsOf(events, "operation.started")).toHaveLength(2);
  });
});

describe("a failed summary pauses compaction for a few steps, not for the whole turn", () => {
  const node = (): Summarize => new Summarize({ over: 400, keepRecentTurns: 1, keepRecentBatches: 2 });
  const failed = (): AiMessage => stepMessage([AiSummaryFailedSchema.parse({ node: node().name, code: "failed", message: "no" })]);

  test.each([
    ["right after the failure", 0, 0],
    ["one batch after it", 2, 0],
    ["a few batches after it", RETRY_AFTER_MESSAGES, 1],
  ])("%s: %i more messages, %i summary calls", async (_name, more, calls) => {
    const start = withBatches(agentContext([user("u1", long)], { turnLength: 1 }), 0, 8);
    const context = withBatches(aiAgentContextAppended(start, failed()), 8, 8 + more / 2);
    const generator = new ScriptedGenerator(SUMMARY);
    const { step } = recordingStep(generator);
    await node().run({ context }, step);
    expect(generator.calls).toBe(calls);
  });
});
