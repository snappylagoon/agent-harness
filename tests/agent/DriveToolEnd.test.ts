import { describe, expect, test } from "bun:test";

import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { drive } from "@agent-harness/agent/harness/Drive";
import {
  aiHarnessEnd,
  aiModelDelta,
  aiModelFinished,
  aiModelStarted,
  aiQuestionAsked,
  aiQuestionExpired,
  aiSessionTitled,
  aiToolEnded,
  aiToolStarted,
} from "@agent-harness/agent/harness/Signals";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { AiRole, aiMessageToolResults } from "@agent-harness/core/Messages";
import { AiStopReason, AiTurnSchema, AiUsageSchema, aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";
import { titled } from "@agent-harness/agent/records/Messages";
import { agentContext, answer, eventsOf, recordingStep, toolCall, user } from "./EngineSupport";
import { aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";

const done = aiToolCompleted("ok");

async function* script(...signals: AiHarnessSignal[]): AsyncGenerator<AiHarnessSignal, void, undefined> {
  yield* signals;
}

async function run(...endings: AiHarnessSignal[]) {
  const { step, events } = recordingStep();
  const generation = toolCall("lookup", { id: "t1" });
  const result = await drive(
    script(aiModelStarted("m1", "pi:test"), aiModelFinished(generation), aiToolStarted("t1"), ...endings, aiHarnessEnd(AiTurnOutcome.Completed)),
    agentContext(),
    step,
    { name: "pi", closer: CLOSE },
  );
  return { result, events };
}

describe("an accepted steer while an assistant message is open", () => {
  test.each([aiHarnessEnd(AiTurnOutcome.Completed), aiHarnessEnd(AiTurnOutcome.Failed), aiHarnessEnd(AiTurnOutcome.Canceled)])("is still recorded exactly once when the harness ends $status", async (ending) => {
    const { step, events } = recordingStep();
    async function* signals(): AsyncGenerator<AiHarnessSignal, void, undefined> {
      yield aiModelStarted("m1", "fixture:model");
      yield aiModelDelta("m1", { kind: "text", index: 0, text: "Starting." });
      const steer = aiSteer(AiAgentCommandName.Inject, user("steer", "also this"));
      step.steering.submit(steer);
      step.steering.acknowledge(steer);
      yield ending;
    }
    await drive(signals(), agentContext(), step, { name: "codex", closer: CLOSE });
    expect(eventsOf(events, "control.applied")).toHaveLength(1);
    expect(step.steering.hasDelivered).toBe(false);
  });
});

describe("a harness that says a tool ended more than once", () => {
  test("once is the baseline: one result event, one tool message", async () => {
    const { result, events } = await run(aiToolEnded("t1", done));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
    expect(result.context.turn.messages.filter((m) => m.role === AiRole.TOOL)).toHaveLength(1);
  });

  test("twice in a row is the same as once", async () => {
    const { result, events } = await run(aiToolEnded("t1", done), aiToolEnded("t1", done));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
    expect(result.context.turn.messages.filter((m) => m.role === AiRole.TOOL)).toHaveLength(1);
  });

  test("a second end after the batch was written is ignored, not a failed turn", async () => {
    const { result, events } = await run(aiToolEnded("t1", done), aiToolEnded("t1", aiToolCompleted("again")));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
  });
});

describe("a harness that emits another assistant message while a tool call is still open", () => {
  test("closes the open call before appending a follow-up text message and ignores late tool signals", async () => {
    const { step, events } = recordingStep();
    const result = await drive(
      script(
        aiModelStarted("m1", "antigravity:test"),
        aiModelFinished(toolCall("execute", { id: "call_1" })),
        aiModelStarted("m2", "antigravity:test"),
        aiModelFinished(answer("continuing after background command")),
        aiToolStarted("call_1"),
        aiToolEnded("call_1", done),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext(),
      step,
      { name: "antigravity", closer: CLOSE },
    );
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(aiMessagesOpenToolUseIds(result.context.messages)).toEqual([]);
    const toolMessages = result.context.turn.messages.filter((m) => m.role === AiRole.TOOL);
    expect(toolMessages).toHaveLength(1);
    expect(aiMessageToolResults(toolMessages[0]!)[0]?.toolUseId).toBe("call_1");
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
  });

  test("closes an overlapping tool call before appending a second tool call message", async () => {
    const { step } = recordingStep();
    const result = await drive(
      script(
        aiModelStarted("m1", "codex:test"),
        aiModelFinished(toolCall("shell", { id: "exec-1" })),
        aiToolStarted("exec-1"),
        aiModelStarted("m2", "codex:test"),
        aiModelFinished(toolCall("shell", { id: "exec-2" })),
        aiToolStarted("exec-2"),
        aiToolEnded("exec-1", aiToolCompleted("late-1")),
        aiToolEnded("exec-2", aiToolCompleted("ok-2")),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext(),
      step,
      { name: "codex", closer: CLOSE },
    );
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(aiMessagesOpenToolUseIds(result.context.messages)).toEqual([]);
    const toolMessages = result.context.turn.messages.filter((m) => m.role === AiRole.TOOL);
    expect(toolMessages).toHaveLength(2);
    expect(aiMessageToolResults(toolMessages[0]!)[0]?.toolUseId).toBe("exec-1");
    expect(aiMessageToolResults(toolMessages[1]!)[0]).toMatchObject({ toolUseId: "exec-2", output: "ok-2", isError: false });
  });

  test("flushes completed sibling results before closing the remaining open call in a batch", async () => {
    const { step } = recordingStep();
    const batch = AiTurnSchema.parse({
      message: {
        id: null,
        role: AiRole.ASSISTANT,
        content: [
          { kind: "tool_use", toolUseId: "c1", name: "read", input: {} },
          { kind: "tool_use", toolUseId: "c2", name: "execute", input: {} },
        ],
      },
      stopReason: AiStopReason.ToolUse,
      usage: AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1 }),
    });
    const result = await drive(
      script(
        aiModelStarted("m1", "antigravity:test"),
        aiModelFinished(batch),
        aiToolEnded("c1", aiToolCompleted("file-body")),
        aiModelStarted("m2", "antigravity:test"),
        aiModelFinished(answer("done")),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext(),
      step,
      { name: "antigravity", closer: CLOSE },
    );
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(aiMessagesOpenToolUseIds(result.context.messages)).toEqual([]);
    const toolMessages = result.context.turn.messages.filter((m) => m.role === AiRole.TOOL);
    expect(toolMessages.flatMap((m) => aiMessageToolResults(m))).toMatchObject([
      { toolUseId: "c1", output: "file-body", isError: false },
      { toolUseId: "c2", isError: true },
    ]);
  });

  test("closes open tool calls via message.appended even when the signal stream throws", async () => {
    const { step, events } = recordingStep();
    async function* failing(): AsyncGenerator<AiHarnessSignal, void, undefined> {
      yield aiModelStarted("m1", "antigravity:test");
      yield aiModelFinished(toolCall("execute", { id: "call_boom" }));
      throw new Error("stream crashed");
    }
    await expect(drive(failing(), agentContext(), step, { name: "antigravity", closer: CLOSE })).rejects.toThrow("stream crashed");
    const appended = eventsOf(events, "message.appended").map((e) => e.message);
    expect(aiMessagesOpenToolUseIds(appended)).toEqual([]);
  });
});

describe("external harness session titles", () => {
  test("sets a first_sentence title immediately at turn start and upgrades it on session_titled", async () => {
    const { step, events } = recordingStep();
    const result = await drive(
      script(
        aiSessionTitled("Investigate harness titles"),
        aiSessionTitled("Different title from the harness"),
        aiModelStarted("m1", "antigravity:test"),
        aiModelFinished(answer("done")),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext([user("m-1", "Check why sessions come out untitled. Then fix it.")]),
      step,
      { name: "antigravity", closer: CLOSE },
    );
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(titled(result.context.messages)).toMatchObject({
      text: "Investigate harness titles",
      address: "harness:antigravity",
    });
    const completedTitles = eventsOf(events, "operation.completed").filter((e) => e.run.operation === "title.generate");
    expect(completedTitles.map((e) => e.run.result)).toMatchObject([
      { text: "Check why sessions come out untitled", address: FIRST_SENTENCE },
      { text: "Investigate harness titles", address: "harness:antigravity" },
    ]);
  });

  test("keeps the first_sentence title when the harness never emits session_titled", async () => {
    const { step } = recordingStep();
    const result = await drive(
      script(
        aiModelStarted("m1", "claude_code:test"),
        aiModelFinished(answer("done")),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext([user("m-1", "Refactor sidebar layout")]),
      step,
      { name: "claude_code", closer: CLOSE },
    );
    expect(titled(result.context.messages)).toMatchObject({
      text: "Refactor sidebar layout",
      address: FIRST_SENTENCE,
    });
  });

  test("drive handles question_asked -> question_expired -> tool_ended cleanly as a completed question result", async () => {
    const { askUserQuestion, expiredQuestionResult } = await import("@agent-harness/agent/tools/Ask");
    const { step, events } = recordingStep();
    const qInput = { title: "Pick", questions: [{ id: "q1", title: "Which?", options: [{ id: "a", title: "A" }] }] };
    const ask = askUserQuestion({ callId: "q1", toolUseId: "q1", input: qInput });
    const result = await drive(
      script(
        aiModelStarted("m1", "codex:test"),
        aiModelFinished(toolCall("ask_user_question", { id: "q1", input: qInput })),
        aiQuestionAsked("q1", ask, null),
        aiQuestionExpired("q1", ask, 15),
        aiToolEnded("q1", aiToolCompleted(expiredQuestionResult(ask, 15))),
        aiModelStarted("m2", "codex:test"),
        aiModelFinished(answer("Proceeding with A.")),
        aiHarnessEnd(AiTurnOutcome.Completed),
      ),
      agentContext(),
      step,
      { name: "codex", closer: CLOSE },
    );
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "ask.expired")).toHaveLength(1);
    const toolMessages = result.context.turn.messages.filter((m) => m.role === AiRole.TOOL);
    expect(toolMessages).toHaveLength(1);
    const tr = aiMessageToolResults(toolMessages[0]!)[0];
    expect(tr?.isError).toBe(false);
    expect(JSON.parse(tr?.output ?? "{}")).toMatchObject({ outcome: "expired", timed_out: true, seconds: 15 });
  });
});
