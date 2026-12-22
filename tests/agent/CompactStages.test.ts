import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { APPLY_CHECKPOINTS } from "@agent-harness/core";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { Compact, CompactEvent, CompactState, nextCompactState } from "@agent-harness/agent/default/nodes/Compact";
import { AiOutcome } from "@agent-harness/agent/engine/Node";
import { cutToolResults, dedupeSkillParts, shrinkOldToolOutputs, KEEP_CHARS } from "@agent-harness/agent/engine/Shrink";
import { AiAgentContextSchema, aiAgentContextSentMessages } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { AiContextCompactedExtension } from "@agent-harness/agent/records/Messages";
import { ScriptedGenerator, agentContext, answer, eventsOf, recordingStep, user } from "./EngineSupport";

const long = "word ".repeat(80);
const assistant = (id: string, text: string): AiMessage => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const conversation = (): AiMessage[] => [user("u1", long), assistant("a1", long), user("u2", long), assistant("a2", long), user("u3", long)];
const SUMMARY = answer('{"summary": "the earlier talk", "left_out": ""}');
const S = CompactState;
const E = CompactEvent;

describe("the compact state machine: one transition per state and event", () => {
  const rows: [CompactState, CompactEvent, CompactState][] = [
    [S.Measuring, E.SizeUnder, S.UnderThreshold],
    [S.Measuring, E.SizeOver, S.StillOver],
    [S.StillOver, E.CheckpointApplied, S.CheckpointReady],
    [S.StillOver, E.Pruned, S.CheckpointReady],
    [S.StillOver, E.NothingToApply, S.Gap],
    [S.CheckpointReady, E.SizeUnder, S.Done],
    [S.CheckpointReady, E.SizeOver, S.StillOver],
    [S.Gap, E.SummarizerOk, S.Done],
    [S.Gap, E.NothingToSummarise, S.Done],
    [S.Gap, E.SummarizerError, S.SummarizerFailed],
    [S.UnderThreshold, E.SizeOver, S.UnderThreshold],
    [S.Done, E.SummarizerError, S.Done],
    [S.SummarizerFailed, E.SummarizerOk, S.SummarizerFailed],
    [S.Gap, E.SizeUnder, S.Gap],
    [S.Measuring, E.CadenceDue, S.StillOver],
    [S.StillOver, E.CadenceEmpty, S.Done],
    [S.UnderThreshold, E.CadenceDue, S.UnderThreshold],
  ];
  test.each(rows)("%s on %s goes to %s", (state, event, next) => {
    expect(nextCompactState(state, event)).toBe(next);
  });

  test("every state handles every event without throwing", () => {
    for (const state of Object.values(S)) {
      for (const event of Object.values(E)) {
        expect(Object.values(S)).toContain(nextCompactState(state, event));
      }
    }
  });
});

describe("the compact node: stages in order, a call only for the gap", () => {
  const checkpoint = { id: "cp1", content: "stored summary", throughTurnId: "t0", coveredMessageIds: ["u1", "a1"] };
  const withCheckpoint = (context: AiAgentContext, ...more: object[]): AiAgentContext =>
    AiAgentContextSchema.parse({ ...context, availableSummaries: [checkpoint, ...more] });

  test("under the threshold: success, no output, no call", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step } = recordingStep(generator);
    const out = await new Compact({ over: 100_000, keepRecentTurns: 1 }).run({ context: agentContext(conversation(), { turnLength: 1 }) }, step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(out.messages).toHaveLength(0);
    expect(generator.calls).toBe(0);
  });

  test("a ready checkpoint is applied with no call, and sends in place of what it covers", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step, events } = recordingStep(generator);
    const context = withCheckpoint(agentContext(conversation(), { turnLength: 1 }));
    const out = await new Compact({ over: 400, keepRecentTurns: 1 }).run({ context }, step);
    expect(generator.calls).toBe(0);
    expect(out.messages).toHaveLength(1);
    const record = out.messages[0]?.content.find((part) => part.kind === "extension");
    expect(record).toBeDefined();
    const applied = { ...context, messages: [...context.messages, out.messages[0] as AiMessage] };
    expect(aiAgentContextSentMessages(applied as AiAgentContext).map((m) => m.id)).toEqual(["cp1", "u2", "a2", "u3"]);
    expect(eventsOf(events, "operation.started")).toEqual([]);
  });

  test("a checkpoint that covers the recent turn is not ready: the summarizer runs for the gap", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step } = recordingStep(generator);
    const reaching = withCheckpoint(agentContext(conversation(), { turnLength: 1 }));
    const context = AiAgentContextSchema.parse({ ...reaching, availableSummaries: [{ ...checkpoint, coveredMessageIds: ["u1", "a1", "u3"] }] });
    const out = await new Compact({ over: 10, keepRecentTurns: 1 }).run({ context }, step);
    expect(generator.calls).toBe(1);
    expect(out.messages.some((m) => aiMessageText(m).includes("the earlier talk"))).toBe(true);
  });

  test("a checkpoint is not bound mid-turn once the turn has generated, unless it is told to", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step } = recordingStep(generator);
    const context = withCheckpoint(agentContext(conversation(), { turnLength: 1 }));
    const out = await new Compact({ over: 400, keepRecentTurns: 1, bindCheckpoints: false }).run({ context }, step);
    expect(out.messages.every((m) => !m.content.some((part) => AiContextCompactedExtension.is(part)))).toBe(true);
    expect(generator.calls).toBe(1);
  });

  describe("apply_checkpoints: a ready checkpoint under the threshold", () => {
    const cadence = { over: 100_000, keepRecentTurns: 1 };
    const covering = (context: AiAgentContext): AiAgentContext =>
      AiAgentContextSchema.parse({
        ...context,
        availableSummaries: [{ ...checkpoint, coveredTurnIds: Array.from({ length: 8 }, (_, i) => `t${i}`) }],
      });

    test("on_cadence at turn start applies it with no call, and the record names the checkpoint", async () => {
      const generator = new ScriptedGenerator(SUMMARY);
      const { step } = recordingStep(generator);
      const context = covering(agentContext(conversation(), { turnLength: 1 }));
      const out = await new Compact({ ...cadence, applyCheckpoints: APPLY_CHECKPOINTS.OnCadence }).run({ context }, step);
      expect(generator.calls).toBe(0);
      expect(out.messages).toHaveLength(1);
      const record = out.messages[0]?.content.find((part) => AiContextCompactedExtension.is(part));
      expect(JSON.stringify(record)).toContain("cp1");
    });

    test("on_threshold (the default) applies nothing on the same context", async () => {
      const generator = new ScriptedGenerator(SUMMARY);
      const { step } = recordingStep(generator);
      const context = covering(agentContext(conversation(), { turnLength: 1 }));
      const out = await new Compact(cadence).run({ context }, step);
      expect(out.messages).toHaveLength(0);
      expect(generator.calls).toBe(0);
    });

    test("on_cadence with no ready checkpoint: no call, nothing applied", async () => {
      const generator = new ScriptedGenerator(SUMMARY);
      const { step } = recordingStep(generator);
      const out = await new Compact({ ...cadence, applyCheckpoints: APPLY_CHECKPOINTS.OnCadence, pruneToolOutputs: true }).run(
        { context: agentContext(conversation(), { turnLength: 1 }) },
        step,
      );
      expect(out.messages).toHaveLength(0);
      expect(generator.calls).toBe(0);
    });
  });

  test("no checkpoint: the summarizer path gives what Summarize gives", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step } = recordingStep(generator);
    const out = await new Compact({ over: 10, keepRecentTurns: 1 }).run({ context: agentContext(conversation(), { turnLength: 1 }) }, step);
    expect(generator.calls).toBe(1);
    expect(out.messages).toHaveLength(2);
    expect(OPERATIONS["summaries.session"].id).toBeDefined();
  });
});

describe("the deterministic shrink", () => {
  const tool = (id: string, output: string): AiMessage => ({
    id,
    role: AiRole.TOOL,
    content: [{ kind: "tool_result", toolUseId: `tu-${id}`, output, isError: false }],
    caller: null,
  });
  const big = "x".repeat(KEEP_CHARS * 3);

  test("cuts the old tool results, keeps the newest batches and the turn in flight", () => {
    const messages = [user("u"), tool("t1", big), tool("t2", big), tool("t3", big)];
    const out = shrinkOldToolOutputs(messages, { keepRecentBatches: 1, inFlight: new Set(["t1"]) });
    expect(out.toolUseIds).toEqual(["tu-t2"]);
    expect(out.messages[1]).toBe(messages[1]);
    expect(out.messages[3]).toBe(messages[3]);
  });

  test("a stored id list replays the same cut", () => {
    const message = tool("t1", big);
    const once = shrinkOldToolOutputs([user("u"), message, tool("t2", "s")], { keepRecentBatches: 1 });
    expect(cutToolResults(message, new Set(once.toolUseIds))).toEqual(once.messages[1]!);
  });

  test("a repeated skill payload keeps only the newest", () => {
    const skill = (id: string, text: string): AiMessage => ({
      id,
      role: AiRole.USER,
      content: [{ kind: "text", text: "ask" }, { kind: "text", text, source: { kind: "skill", name: "lint" } }],
      caller: null,
    });
    const out = dedupeSkillParts([skill("m1", "old"), user("m2"), skill("m3", "new")]);
    expect(out.map((m) => m.content.length)).toEqual([1, 1, 2]);
    expect(out.at(-1)?.content[1]).toMatchObject({ text: "new" });
  });
});
