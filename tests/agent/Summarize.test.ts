import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationSkipReason } from "@agent-harness/core/operations/Run";
import { Summarize } from "@agent-harness/agent/default/nodes/Operations";
import { AiOutcome } from "@agent-harness/agent/engine/Node";
import type { OperationsSettings } from "@agent-harness/agent/records/Settings";
import { ScriptedGenerator, agentContext, answer, eventsOf, recordingStep, user } from "./EngineSupport";

const SUMMARIES = OPERATIONS["summaries.session"].id;
const long = "word ".repeat(80);
const assistant = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const conversation = (): AiMessage[] => [user("u1", long), assistant("a1", long), user("u2", long), assistant("a2", long), user("u3", long)];
const SUMMARY = answer('{"summary": "the earlier talk", "left_out": ""}');

describe("the summary is a run of summaries.session that is skipped, not failed, when it cannot be made", () => {
  const cases: { name: string; operations?: OperationsSettings; budget?: object; spend?: object; reason: OperationSkipReason }[] = [
    {
      name: "the turn's allowance for side calls is spent",
      budget: { maxOperationTokens: 10 },
      spend: { operations: { inputTokens: 50, outputTokens: 0 } },
      reason: OperationSkipReason.BudgetSpent,
    },
    { name: "a layer switched the operation off", operations: { summaries: { enabled: false } } as OperationsSettings, reason: OperationSkipReason.Disabled },
  ];

  test.each(cases)("$name: no call, one operation.skipped, nothing stored, the turn goes on even when required", async (row) => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step, events } = recordingStep(generator);
    const base = agentContext(conversation(), { turnLength: 1, ...(row.budget === undefined ? {} : { budget: row.budget }), ...(row.spend === undefined ? {} : { spend: row.spend }) });
    const context = row.operations === undefined ? base : { ...base, settings: { ...base.settings, operations: row.operations } };
    const out = await new Summarize({ over: 10, keepRecentTurns: 1, required: true }).run({ context }, step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(out.messages).toHaveLength(0);
    expect(generator.calls).toBe(0);
    expect(eventsOf(events, "operation.skipped").map((event) => [event.run.operation, event.run.skipReason])).toEqual([[SUMMARIES, row.reason]]);
    expect(eventsOf(events, "operation.failed")).toEqual([]);
  });
});
