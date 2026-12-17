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

describe("the summary keeps the newest skill bodies of what it covers, within the budget", () => {
  const withSkill = (id: string, name: string, body: string): AiMessage => {
    const base = user(id, long);
    return { ...base, content: [...base.content, { kind: "text", text: body, source: { kind: "skill", name } }] };
  };
  const block = (name: string, size: number): string => `[Skill: ${name}]\n${"x".repeat(size)}\n[/Skill]`;
  const cases: { name: string; first: string; second: string; kept: string[] }[] = [
    { name: "both fit", first: block("a", 50), second: block("b", 50), kept: ["a", "b"] },
    { name: "a body at the per-skill cap range still fits", first: block("a", 15_000), second: block("b", 15_000), kept: ["a", "b"] },
    { name: "a body over the per-skill cap is skipped", first: block("a", 50), second: block("b", 25_000), kept: ["a"] },
  ];

  test.each(cases)("$name", async (row) => {
    const messages = [withSkill("u1", "a", row.first), assistant("a1", long), withSkill("u2", "b", row.second), assistant("a2", long), user("u3", long)];
    const { step } = recordingStep(new ScriptedGenerator(SUMMARY));
    const out = await new Summarize({ over: 10, keepRecentTurns: 1 }).run({ context: agentContext(messages, { turnLength: 1 }) }, step);
    const parts = (out.messages[0]?.content ?? []).filter((part) => part.kind === "text" && part.source !== undefined);
    expect(parts.map((part) => (part.kind === "text" ? part.source?.name : ""))).toEqual(row.kept);
    expect(parts.map((part) => (part.kind === "text" ? part.text : ""))).toEqual(row.kept.map((name) => (name === "a" ? row.first : row.second)));
  });
});
