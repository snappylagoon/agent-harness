import { describe, expect, test } from "bun:test";

import { converseRequest } from "@agent-harness/core/bindings/bedrock/Converse";
import { wireToolId } from "@agent-harness/core/converters/bedrock";
import type { Wire } from "@agent-harness/core/bindings/bedrock/Converse";
import { AiClient } from "@agent-harness/core/Client";
import type { ChatRequest, ChatResult } from "@agent-harness/core/converters/Converter";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiMessageSchema, AiRole, aiMessageFromText, aiMessageWithOrigin } from "@agent-harness/core/Messages";
import { AiProviderModelSchema, AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { adapterFor } from "@agent-harness/core/reasoning/Registry";
import { ReasoningReplay } from "@agent-harness/core/reasoning/Adapter";
import { OpenAiDialect, OpenAiFlavour } from "@agent-harness/core/converters/openai";
import { WEATHER_TOOL, ollamaChatRequest, text, textContext, userMessage } from "./BindingsSupport";

const HAIKU55 = "eu.anthropic.claude-haiku-5-5";
const SONNET46 = "eu.anthropic.claude-sonnet-4-6";
const GLM = "global.zai.glm-5.3";
const KIMI = "global.moonshotai.kimi-k3";

test("DeepSeek direct replays its own reasoning while the imported Bedrock dialect still drops it", () => {
  const key = { labModelId: "deepseek/deepseek-flash", modelId: "deepseek-flash", protocol: OpenAiFlavour.OpenAi };
  expect(adapterFor({ ...key, dialect: OpenAiDialect.DeepSeek }).replay).toBe(ReasoningReplay.Own);
  expect(adapterFor(key).replay).toBe(ReasoningReplay.None);
});

type Part = Record<string, unknown>;

// One reasoning block each family writes, as it is stored: who wrote it, and what proves it.
const GLM_BLOCK: Part = { kind: "reasoning", text: "glm thought", origin: "zai" };
const LEGACY_UNSIGNED: Part = { kind: "reasoning", text: "old thought" };
const LEGACY_SIGNED: Part = { kind: "reasoning", text: "old claude", signature: "sig-old" };
const CLAUDE_BLOCK: Part = { kind: "reasoning", text: "claude thought", signature: "sig", origin: "anthropic" };
const CLAUDE_REDACTED: Part = { kind: "reasoning", redactedData: "AQID", origin: "anthropic" };
const SIGNED_ONLY: Part = { kind: "reasoning", signature: "sig-only", origin: "anthropic" };

function history(block: Part): Record<string, unknown>[] {
  return [
    userMessage(text("first")),
    { role: AiRole.ASSISTANT, content: [block, text("answer")] },
    userMessage(text("second")),
  ];
}

function assistantBlocks(modelId: string, block: Part, reasoning: string | null = "high"): Wire[] {
  const built = converseRequest(textContext({ modelId, messages: history(block), settings: reasoning ? { reasoning } : {} }));
  if (isAiCallError(built)) {
    throw new Error(`refused: ${built.message}`);
  }
  return (built["messages"] as { content: Wire[] }[])[1]!.content;
}

const THINKING = (blocks: Wire[]): Wire[] => blocks.filter((block) => "reasoningContent" in block);

describe("which earlier reasoning each family is sent", () => {
  // history shape x target family -> the reasoning blocks of the assistant message sent
  const cases: [string, Part, string, Wire[]][] = [
    // the reported bug: GLM's unsigned reasoning must never reach Claude
    ["GLM block", GLM_BLOCK, HAIKU55, []],
    ["unsigned legacy block", LEGACY_UNSIGNED, HAIKU55, []],
    ["GLM block", GLM_BLOCK, SONNET46, []],
    ["Claude block", CLAUDE_BLOCK, HAIKU55, [{ reasoningContent: { reasoningText: { text: "claude thought", signature: "sig" } } }]],
    ["signed legacy block", LEGACY_SIGNED, HAIKU55, [{ reasoningContent: { reasoningText: { text: "old claude", signature: "sig-old" } } }]],
    ["legacy redacted block (could be any family's)", { kind: "reasoning", redactedData: "AQID" }, HAIKU55, []],
    ["Claude redacted block", CLAUDE_REDACTED, HAIKU55, [{ reasoningContent: { redactedContent: new Uint8Array([1, 2, 3]) } }]],
    ["Claude signature-only block", SIGNED_ONLY, HAIKU55, [{ reasoningContent: { reasoningText: { text: "", signature: "sig-only" } } }]],
    // Claude's signed and redacted blocks mean nothing to the others, and some fail on any replay
    ["Claude block", CLAUDE_BLOCK, GLM, []],
    ["Claude redacted block", CLAUDE_REDACTED, GLM, []],
    ["Claude block", CLAUDE_BLOCK, KIMI, []],
    ["GLM block", GLM_BLOCK, KIMI, []],
    ["GLM block", GLM_BLOCK, GLM, []],
  ];
  test.each(cases)("%s to %s", (_shape, block, modelId, expected) => {
    const sent = THINKING(assistantBlocks(modelId, block, modelId.includes("anthropic") ? "high" : null));
    expect(sent).toEqual(expected);
  });

  test("a message left with no block is still the assistant's text", () => {
    expect(assistantBlocks(HAIKU55, GLM_BLOCK)).toEqual([{ text: "answer" }]);
  });

  test("Claude with reasoning turned off still takes its own signed blocks", () => {
    expect(THINKING(assistantBlocks(SONNET46, CLAUDE_BLOCK, "off"))).toHaveLength(1);
  });

  test("Ollama is sent its own thinking and the unknown, never another family's signed block text twice", () => {
    const sent = (block: Part): unknown => {
      const built = ollamaChatRequest(
        textContext({ modelId: "qwen3:8b", messages: history(block) }),
        { stream: false, contextTokens: 4096 },
      );
      if (isAiCallError(built)) {
        throw new Error(built.message);
      }
      return (built["messages"] as Wire[])[1]!["thinking"];
    };
    expect(sent({ kind: "reasoning", text: "local", origin: "ollama" })).toBe("local");
    expect(sent(GLM_BLOCK)).toBeUndefined();
  });
});

describe("a tool loop that switches model", () => {
  const loop = (block: Part): Record<string, unknown>[] => [
    userMessage(text("weather?")),
    { role: AiRole.ASSISTANT, content: [block, { kind: "tool_use", toolUseId: "t1", name: "weather", input: {} }] },
    { role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: "t1", output: "rain", isError: false }] },
  ];
  const ask = (block: Part, reasoning: string) =>
    converseRequest(textContext({ modelId: HAIKU55, tools: [WEATHER_TOOL], messages: loop(block), settings: { reasoning } }));

  test("Claude's own thinking stays beside its tool call", () => {
    const built = ask(CLAUDE_BLOCK, "high");
    expect(isAiCallError(built)).toBe(false);
  });

  test("another family's thinking in the turn in progress is refused readably, not sent", () => {
    const built = ask(GLM_BLOCK, "high");
    expect(isAiCallError(built) && built.message).toContain("turn reasoning off");
  });
});

describe("tool call ids", () => {
  test.each([
    ["call_1", "call_1"],
    ["fc_123|abc.def:9", "fc_123_abc_def_9"],
    ["x".repeat(100), "x".repeat(64)],
  ])("%s is sent as %s", (id, sent) => {
    expect(wireToolId(id)).toBe(sent);
  });
});

describe("the registry", () => {
  test.each([
    [OpenAiFlavour.OpenRouter, "openai/gpt-6-luna", ReasoningReplay.Own],
    [OpenAiFlavour.OpenAi, "openai/gpt-6-luna", ReasoningReplay.None],
    [OpenAiFlavour.OpenRouter, "anthropic/claude-sonnet-5-5", ReasoningReplay.OwnSigned],
  ])("%s %s retains its replay policy %s", (protocol, labModelId, replay) => {
    expect(adapterFor({ protocol, labModelId, modelId: labModelId }).replay).toBe(replay);
  });

  test.each([
    [{ labModelId: "zai/glm-5.3", modelId: GLM }, "zai"],
    [{ labModelId: "anthropic/claude-haiku-5-5", modelId: HAIKU55 }, "anthropic"],
    [{ modelId: SONNET46 }, "anthropic"],
    [{ modelId: GLM }, "zai"],
    [{ modelId: KIMI }, "moonshotai"],
    [{ modelId: "llama3", protocol: "ollama" }, "ollama"],
    [{ modelId: "mystery" }, "unknown"],
  ])("%j is the %s family", (key, family) => {
    expect(adapterFor(key).family).toBe(family);
  });

  test("the producer is stamped once and never overwritten", () => {
    const message = AiMessageSchema.parse({ role: AiRole.ASSISTANT, content: [LEGACY_UNSIGNED, CLAUDE_BLOCK, text("x")] });
    const stamped = aiMessageWithOrigin(message, "zai");
    expect(stamped.content.map((part) => (part.kind === "reasoning" ? part.origin : "-"))).toEqual(["zai", "anthropic", "-"]);
  });
});

describe("the client", () => {
  const reasoningAnswer = {
    id: "r1",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: "42", reasoning_details: [{ type: "reasoning.text", text: "thinking", index: 0 }] },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  } as unknown as ChatResult;
  const sent: ChatRequest[] = [];
  const binding: IAiBinding = {
    shape: BINDING_SHAPE_CHAT,
    async generate(request) {
      sent.push(request);
      return reasoningAnswer;
    },
    async *stream() {
      throw new Error("not streamed");
    },
  };
  const model = (id: string) =>
    AiProviderModelSchema.parse({ providerId: "t", id, settings: modelSettingsOf(textInTextOut({ contextTokens: 1000, outputTokens: 100 })) });
  const client = new AiClient(
    new InMemoryCatalogue({
      providers: [AiProviderSchema.parse({ id: "t", protocol: "fake" })],
      providerModels: [model("a"), model("b")],
    }),
    () => binding,
  );

  test("marks the reasoning an answer carries with the family that wrote it, and sends it back to that family only", async () => {
    const first = await client.text("t:a", "q");
    if (isAiCallError(first) || !("message" in first)) {
      throw new Error("no answer");
    }
    expect(first.message.content[0]).toMatchObject({ kind: "reasoning", origin: "fake" });
    // a block of another family, as an earlier turn on another model left it
    const foreign = AiMessageSchema.parse({ role: AiRole.ASSISTANT, content: [{ kind: "reasoning", text: "x", origin: "zai" }, { kind: "text", text: "y" }] });
    await client.text("t:b", [aiMessageFromText(AiRole.USER, "q"), first.message, aiMessageFromText(AiRole.USER, "again")]);
    await client.text("t:b", [aiMessageFromText(AiRole.USER, "q"), foreign, aiMessageFromText(AiRole.USER, "again")]);
    const detailsOf = (request: ChatRequest | undefined): unknown => (request?.messages[1] as { reasoning_details?: unknown } | undefined)?.reasoning_details;
    expect(detailsOf(sent.at(-2))).toMatchObject([{ type: "reasoning.text", text: "thinking" }]);
    expect(detailsOf(sent.at(-1))).toBeUndefined();
    expect(sent.at(-1)!.messages[1]).toMatchObject({ role: "assistant", content: "y" });
  });
});

describe("the effort each family is asked in", () => {
  const fields = (modelId: string, reasoning: string | undefined) => {
    const built = converseRequest(textContext({ modelId, settings: reasoning === undefined ? {} : { reasoning } }));
    return isAiCallError(built) ? built.message : built["additionalModelRequestFields"];
  };
  test.each([
    [GLM, "medium", { reasoning_effort: "medium" }],
    [KIMI, "high", { reasoning_effort: "high" }],
    // without a value Kimi reasons at its maximum, so off is said
    [KIMI, "off", { reasoning_effort: "none" }],
    [GLM, undefined, undefined],
    [HAIKU55, "medium", { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "medium" } }],
    ["global.xai.grok-4.7", "low", "no reasoning dialect"],
  ])("%s at %s", (modelId, reasoning, expected) => {
    const got = fields(modelId, reasoning);
    if (typeof expected === "string") {
      expect(got).toContain(expected);
    } else {
      expect(got).toEqual(expected);
    }
  });
});
