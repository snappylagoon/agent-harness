import { describe, expect, test } from "bun:test";

import { converseRequest } from "@agent-harness/core/bindings/bedrock/Converse";
import { SCHEMA_BOUND_LIMIT, boundedSchema } from "@agent-harness/core/converters/bedrock";
import type { Wire } from "@agent-harness/core/bindings/bedrock/Converse";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { StreamAssembler } from "@agent-harness/core/generation/Streaming";
import type { AiDelta } from "@agent-harness/core/generation/Streaming";
import { AiRole } from "@agent-harness/core/Messages";
import { WEATHER_TOOL, text, textContext, userMessage } from "./BindingsSupport";

function request(context: Parameters<typeof converseRequest>[0]): Wire {
  const built = converseRequest(context);
  if (isAiCallError(built)) {
    throw new Error(`refused: ${built.code} ${built.message}`);
  }
  return built;
}

function refusal(context: Parameters<typeof converseRequest>[0]): AiCallError {
  const built = converseRequest(context);
  if (!isAiCallError(built)) {
    throw new Error("expected a refusal");
  }
  return built;
}

describe("context to Converse request", () => {
  test("a plain call carries the model, messages, system and inference config", () => {
    const built = request(textContext({ system: "be brief", settings: { temperature: 0.5, stopSequences: ["END"] } }));
    expect(built["modelId"]).toBe("eu.anthropic.claude-sonnet-4-5-20250929-v1:0");
    expect(built["messages"]).toEqual([{ role: "user", content: [{ text: "hello" }] }]);
    expect(built["system"]).toEqual([{ text: "be brief" }]);
    expect(built["inferenceConfig"]).toEqual({ maxTokens: 4096, temperature: 0.5, stopSequences: ["END"] });
    expect("toolConfig" in built).toBe(false);
  });

  test("blank text parts are dropped, and a message left empty is left out", () => {
    const built = request(
      textContext({ messages: [userMessage(text("   ")), { role: AiRole.USER, content: [text("real")] }] }),
    );
    expect(built["messages"]).toEqual([{ role: "user", content: [{ text: "real" }] }]);
  });

  test("a tool turn merges into the user turn after it, and an empty output is sent as (no output)", () => {
    const context = textContext({
      tools: [WEATHER_TOOL],
      messages: [
        userMessage(text("weather?")),
        {
          role: AiRole.ASSISTANT,
          content: [
            { kind: "reasoning", text: "thinking", signature: "sig" },
            { kind: "tool_use", toolUseId: "t1", name: "weather", input: { city: "Oslo" } },
          ],
        },
        { role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: "t1", output: "  ", isError: true }] },
        userMessage(text("thanks")),
      ],
    });
    const built = request(context);
    const messages = built["messages"] as { role: string; content: Wire[] }[];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1]?.content).toEqual([
      { reasoningContent: { reasoningText: { text: "thinking", signature: "sig" } } },
      { toolUse: { toolUseId: "t1", name: "weather", input: { city: "Oslo" } } },
    ]);
    expect(messages[2]?.content).toEqual([
      { toolResult: { toolUseId: "t1", content: [{ text: "(no output)" }], status: "error" } },
      { text: "thanks" },
    ]);
    expect(built["toolConfig"]).toEqual({
      tools: [
        { toolSpec: { name: "weather", description: "weather in a city", inputSchema: { json: WEATHER_TOOL.inputSchema } } },
      ],
    });
  });

  test("redacted reasoning goes back as bytes", () => {
    const context = textContext({
      messages: [
        userMessage(text("hi")),
        {
          role: AiRole.ASSISTANT,
          content: [{ kind: "reasoning", redactedData: Buffer.from("secret").toString("base64"), origin: "anthropic" }, text("ok")],
        },
        userMessage(text("again")),
      ],
    });
    const messages = request(context)["messages"] as { content: Wire[] }[];
    const block = messages[1]?.content[0] as { reasoningContent: { redactedContent: Uint8Array } };
    expect(Buffer.from(block.reasoningContent.redactedContent).toString()).toBe("secret");
  });

  test("a cache point is sent in place", () => {
    const context = textContext({ messages: [userMessage(text("big"), { kind: "cache_point" })] });
    expect((request(context)["messages"] as { content: Wire[] }[])[0]?.content).toEqual([
      { text: "big" },
      { cachePoint: { type: "default" } },
    ]);
  });

  test("tool choice: any, named, and the refusals", () => {
    const off = { reasoning: "off" };
    const withChoice = (toolChoice: Record<string, unknown>) =>
      textContext({ tools: [WEATHER_TOOL], settings: { ...off, toolChoice } });
    expect(request(withChoice({ any: true }))["toolConfig"]).toMatchObject({ toolChoice: { any: {} } });
    expect(request(withChoice({ name: "weather" }))["toolConfig"]).toMatchObject({
      toolChoice: { tool: { name: "weather" } },
    });
    expect(refusal(textContext({ settings: { toolChoice: { any: true } } })).code).toBe("unsupported_setting");
    expect(
      refusal(textContext({ tools: [WEATHER_TOOL], settings: { reasoning: "high", toolChoice: { any: true } } })).message,
    ).toContain("forced tool call");
    expect(refusal(withChoice({ name: "nope" })).message).toContain("is not declared");
  });

  test("what Converse cannot take is refused before the call", () => {
    expect(refusal(textContext({ settings: { temperature: 0 } })).code).toBe("unsupported_value");
    expect(refusal(textContext({ settings: { seed: 1 } })).message).toBe("Converse takes no seed");
    expect(refusal(textContext({ settings: { responseFormat: { type: "json" } } })).code).toBe("unsupported_setting");
    const history = textContext({
      messages: [
        userMessage(text("x")),
        { role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: "t", name: "weather", input: {} }] },
        { role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: "t", output: "sun" }] },
      ],
    });
    expect(refusal(history).message).toContain("toolConfig");
  });

  test("a model with no reasoning dialect is refused an explicit effort", () => {
    const error = refusal(textContext({ modelId: "eu.amazon.nova-2-lite-v1:0", settings: { reasoning: "low" } }));
    expect(error.code).toBe("unsupported_setting");
    expect(request(textContext({ modelId: "eu.amazon.nova-2-lite-v1:0" }))["additionalModelRequestFields"]).toBeUndefined();
  });

  test("Claude reasoning rides additionalModelRequestFields", () => {
    const built = request(textContext({ settings: { reasoning: "low", maxOutputTokens: 8192 } }));
    expect(built["additionalModelRequestFields"]).toEqual({ thinking: { type: "enabled", budget_tokens: 1024 } });
  });

  test("files: bytes and s3 pass, http is refused, an unlisted text format is inlined", () => {
    const png = { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array([1, 2, 3]) } };
    const pdf = {
      kind: "file",
      mediaType: "application/pdf",
      name: "report",
      source: { kind: "uri", uri: "s3://bucket/r.pdf" },
    };
    const built = request(textContext({ messages: [userMessage(text("see"), png, pdf)] }));
    const content = (built["messages"] as { content: Wire[] }[])[0]?.content;
    expect(content?.[1]).toEqual({ image: { format: "png", source: { bytes: new Uint8Array([1, 2, 3]) } } });
    expect(content?.[2]).toEqual({
      document: { format: "pdf", name: "report", source: { s3Location: { uri: "s3://bucket/r.pdf" } } },
    });
    const http = { kind: "file", mediaType: "image/png", source: { kind: "uri", uri: "https://x.test/a.png" } };
    expect(refusal(textContext({ messages: [userMessage(http)] })).code).toBe("unsupported_source");
    const xml = {
      kind: "file",
      mediaType: "application/xml",
      name: "data",
      source: { kind: "bytes", data: new TextEncoder().encode("<a/>") },
    };
    const inlined = request(textContext({ messages: [userMessage(xml)] }));
    const block = (inlined["messages"] as { content: Wire[] }[])[0]?.content[0] as { text: string };
    expect(block.text).toContain("<a/>");
    expect(block.text.startsWith("<file name='data'")).toBe(true);
  });
});

describe("boundedSchema", () => {
  const big = SCHEMA_BOUND_LIMIT + 1;

  test.each([
    ["maxLength", { type: "string", maxLength: big }, { type: "string" }],
    ["maxItems", { type: "array", maxItems: big, items: { type: "string" } }, { type: "array", items: { type: "string" } }],
    ["maxProperties", { type: "object", maxProperties: big }, { type: "object" }],
    ["a bound deep inside", { type: "object", properties: { a: { anyOf: [{ type: "string", maxLength: big }] } } }, { type: "object", properties: { a: { anyOf: [{ type: "string" }] } } }],
    ["a bound at the limit stays", { type: "string", maxLength: SCHEMA_BOUND_LIMIT }, { type: "string", maxLength: SCHEMA_BOUND_LIMIT }],
    ["a small bound stays", { type: "string", maxLength: 80 }, { type: "string", maxLength: 80 }],
    ["a property that is named maxLength stays", { type: "object", properties: { maxLength: { type: "number" } } }, { type: "object", properties: { maxLength: { type: "number" } } }],
  ])("%s", (_name, schema, expected) => {
    expect(boundedSchema(schema)).toEqual(expected);
  });

  test("the request carries the bounded schema", () => {
    const tool = { ...WEATHER_TOOL, inputSchema: { type: "object", properties: { q: { type: "string", maxLength: big } } } };
    const built = request(textContext({ tools: [tool] }));
    expect(JSON.stringify(built["toolConfig"])).not.toContain("maxLength");
  });
});
