import { describe, expect, test } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { reasoningFromEfforts, textInTextOut } from "@agent-harness/core/models/Capabilities";
import { shrink, recoverable, KEEP_CHARS } from "@agent-harness/agent/engine/Recovery";
import { resolveRecoverySettings } from "@agent-harness/agent/records/AgentConfig";
import { ModelInputSchema } from "@agent-harness/agent/records/ModelInput";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { SETTINGS, ScriptedGenerator, answer, chatToolResults, eventsOf, toolCall, user } from "./EngineSupport";
import type { Scripted } from "./EngineSupport";

const CARD_MAX = 4096;

/** What the stream assembler returns for a tool call the output cap cut off. */
function cutOff(toolUseId: string, name = "lookup"): Scripted {
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: "output_truncated",
    message: `the model ran out of output tokens in tool_use '${toolUseId}' (${name})`,
    retryable: false,
    partial: { id: null, role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId, name, input: {} }], caller: null },
  });
}

const FULL = aiCallError({
  kind: AiCallErrorKind.Request,
  code: "context_window_exceeded",
  message: "the conversation filled the model's context window",
  retryable: false,
});

/** The scripted model with a card whose output maximum is `CARD_MAX`, and that reasons. */
class Reasoner extends ScriptedGenerator {
  override async capabilities(): Promise<ReturnType<typeof textInTextOut>> {
    return textInTextOut({
      contextTokens: 100_000,
      outputTokens: CARD_MAX,
      reasoning: reasoningFromEfforts(["off", "low", "medium", "high"]),
    });
  }
}

const okRuntime = (): FakeRuntime => new FakeRuntime(() => aiToolCompleted("lines for checkout"));

describe("a cut-off tool call", () => {
  test("is asked again once at the model card's maximum, and the retry is the same step", async () => {
    const generator = new ScriptedGenerator(cutOff("tu-1"), toolCall("lookup", { id: "tu-2" }), answer("ok"));
    const runtime = okRuntime();

    const { result, events } = await runDefault(runtime, generator);

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.requests.map((request) => request.max_completion_tokens)).toEqual([
      SETTINGS.maxOutputTokens,
      8_000,
      SETTINGS.maxOutputTokens,
    ]);
    const retrying = eventsOf(events, "model.retrying");
    expect(retrying).toHaveLength(1);
    expect([retrying[0]?.reason, retrying[0]?.maxOutputTokens, retrying[0]?.error.code]).toEqual([
      "output_truncated",
      8_000,
      "output_truncated",
    ]);
    expect(eventsOf(events, "model.failed")).toEqual([]);
    expect(runtime.invoked).toEqual(["lookup"]);
    const uses = result.context.messages.flatMap((message) => message.content.filter((part) => part.kind === "tool_use"));
    expect(uses.map((use) => (use.kind === "tool_use" ? use.toolUseId : ""))).not.toContain("tu-1");
    expect(result.context.turn.spend.steps).toBe(2);
  });

  test("a retry that is cut off again is answered with an error the model reads, and the loop goes on", async () => {
    const generator = new ScriptedGenerator(cutOff("tu-1"), cutOff("tu-1"), answer("I will send less."));
    const runtime = okRuntime();

    const { result } = await runDefault(runtime, generator);

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(runtime.invoked).toEqual([]);
    const tool = result.context.turn.messages.find((message) => message.role === AiRole.TOOL);
    expect(tool?.content[0]).toMatchObject({ toolUseId: "tu-1", isError: true });
    expect(tool?.content[0]?.kind === "tool_result" && tool.content[0].output).toContain("was cut off at the output cap of");
  });

  test("a call cut off again right after the model was told fails the turn", async () => {
    const generator = new ScriptedGenerator(cutOff("tu-1"), cutOff("tu-1"), cutOff("tu-2"), cutOff("tu-2"));

    const { result, events } = await runDefault(okRuntime(), generator);

    expect(result.status).toBe(AiTurnOutcome.Failed);
    expect(result.error?.code).toBe("output_truncated");
    expect(eventsOf(events, "model.failed")).toHaveLength(1);
  });

  test("the escalated cap never exceeds the card's maximum, whatever the ceiling says", async () => {
    const generator = new Reasoner(cutOff("tu-1"), answer("ok"));

    await runDefault(okRuntime(), generator, { recovery: resolveRecoverySettings({ maxOutputTokensCeiling: 999_999 }) });

    expect(generator.requests[1]?.max_completion_tokens).toBe(CARD_MAX);
  });

  test("a ceiling below the card's maximum is the cap", async () => {
    const generator = new Reasoner(cutOff("tu-1"), answer("ok"));

    await runDefault(okRuntime(), generator, { recovery: resolveRecoverySettings({ maxOutputTokensCeiling: 1_000 }) });

    expect(generator.requests[1]?.max_completion_tokens).toBe(1_000);
  });

  test("under `fail` it is the old behaviour: the turn fails with the cut-off error", async () => {
    const generator = new ScriptedGenerator(cutOff("tu-1"), answer("never"));

    const { result, events } = await runDefault(okRuntime(), generator, { recovery: resolveRecoverySettings({ outputTruncated: "fail" }) });

    expect(result.status).toBe(AiTurnOutcome.Failed);
    expect(generator.calls).toBe(1);
    expect(eventsOf(events, "model.retrying")).toEqual([]);
    expect(eventsOf(events, "model.failed")).toHaveLength(1);
  });

  test("under `tell_model` it is not retried, only told", async () => {
    const generator = new ScriptedGenerator(cutOff("tu-1"), answer("ok"));

    const { result, events } = await runDefault(okRuntime(), generator, {
      recovery: resolveRecoverySettings({ outputTruncated: "tell_model" }),
    });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(2);
    expect(eventsOf(events, "model.retrying")).toEqual([]);
  });
});

describe("a full context window", () => {
  test("with nothing to cut it fails the turn with its own error, announced once", async () => {
    const generator = new ScriptedGenerator(FULL, answer("never"));

    const { result, events } = await runDefault(okRuntime(), generator);

    expect(result.status).toBe(AiTurnOutcome.Failed);
    expect(result.error?.code).toBe("context_window_exceeded");
    expect(eventsOf(events, "model.failed")).toHaveLength(1);
    expect(generator.calls).toBe(1);
  });

  test("after tool results it is asked again with the largest cut down, in what is sent only", async () => {
    const big = `${"x".repeat(40_000)}THE END`;
    const runtime = new FakeRuntime(() => aiToolCompleted(big));
    const generator = new ScriptedGenerator(toolCall("lookup"), FULL, answer("ok"));

    const { result, events } = await runDefault(runtime, generator);

    expect(result.status).toBe(AiTurnOutcome.Completed);
    const retrying = eventsOf(events, "model.retrying");
    expect(retrying).toHaveLength(1);
    expect(retrying[0]?.reason).toBe("context_window_exceeded");
    const cutResult = chatToolResults(generator.requests[2]!)[0] ?? "";
    expect(cutResult).toContain("characters cut here to fit the model's context window");
    expect(cutResult.endsWith("THE END")).toBe(true);
    const kept = result.context.messages.flatMap((message) => message.content).find((part) => part.kind === "tool_result");
    expect(kept?.kind === "tool_result" && kept.output).toBe(big);
  });
});

describe("shrink", () => {
  function requestOf(...outputs: string[]) {
    const messages = outputs.flatMap((output, at) => [
      { id: `a-${at}`, role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: `tu-${at}`, name: "lookup", input: {} }], caller: null },
      { id: `t-${at}`, role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: `tu-${at}`, output, isError: false }], caller: null },
    ]);
    return ModelInputSchema.parse({
      messages: [aiMessageFromText(AiRole.USER, "go"), ...messages, aiMessageFromText(AiRole.USER, "again")],
      settings: { kind: "text", modelId: "m", maxOutputTokens: 100 },
    });
  }

  test("cuts the largest result to a head and a tail, never below the least kept", () => {
    const [cut, by] = shrink(requestOf("a".repeat(20_000), "b".repeat(100)), null) ?? [];

    expect(Object.keys(by ?? {})).toEqual(["tu-0"]);
    const first = cut?.messages.flatMap((message) => message.content).find((part) => part.kind === "tool_result");
    expect(first?.kind === "tool_result" && first.output.length).toBeGreaterThan(KEEP_CHARS);
    expect(first?.kind === "tool_result" && first.output).toContain(" of 20000 characters cut here");
  });

  test("has nothing to cut without tool results, or when every one is already short", () => {
    expect(shrink(ModelInputSchema.parse({ messages: [user("m-1")], settings: { kind: "text", modelId: "m", maxOutputTokens: 100 } }), null)).toBeNull();
    expect(shrink(requestOf("short"), null)).toBeNull();
  });

  test("with the window known, cuts until the request is estimated to fit it", () => {
    const request = requestOf("a".repeat(60_000), "b".repeat(60_000));

    const [, by] = shrink(request, 20_000) ?? [];

    // 20k tokens less the 100 reserved, at 4 characters a token and 80% fill: 63_920 characters of room for 120_000
    expect(Object.values(by ?? {}).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(120_000 - 63_920);
  });
});

describe("recoverable", () => {
  const settings = resolveRecoverySettings();

  test("what the settings say, by the error's code", () => {
    expect(recoverable(cutOff("tu-1") as never, settings)).toBe(true);
    expect(recoverable(FULL, settings)).toBe(true);
    expect(recoverable(FULL, resolveRecoverySettings({ contextWindow: "fail" }))).toBe(false);
    expect(recoverable(cutOff("tu-1") as never, resolveRecoverySettings({ outputTruncated: "fail" }))).toBe(false);
    expect(recoverable(aiCallError({ kind: AiCallErrorKind.Request, code: "other", message: "x", retryable: false }), settings)).toBe(false);
  });
});
