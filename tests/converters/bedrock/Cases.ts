import type { ChatInput } from "@agent-harness/core/converters/Chat";
import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import { AiCacheTtl, AiCachePointSchema, AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";

import { WEATHER_TOOL, text, textContext, userMessage } from "../../core/BindingsSupport";

// The main chat requests an existing session sends to Bedrock. Each one's bytes were captured from the Converse request map
// before the converter replaced it (fixtures/<name>.json); the golden test holds the converter to them.

const POINT = { kind: "cache_point" };
const HOUR = { kind: "cache_point", ttl: AiCacheTtl.OneHour };
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const PDF = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
const SONNET_46 = "eu.anthropic.claude-sonnet-4-6";
const SONNET_45 = "eu.anthropic.claude-sonnet-4-5-20250929-v1:0";

const signed = { kind: "reasoning", text: "let me check", signature: "sig-1", redactedData: null, origin: "anthropic" };
const redacted = { kind: "reasoning", text: "", signature: null, redactedData: Buffer.from("opaque").toString("base64"), origin: "anthropic" };
const call = { kind: "tool_use", toolUseId: "toolu_01.a", name: "weather", input: { city: "Porto", units: ["c"] } };
const assistant = (...content: Record<string, unknown>[]): Record<string, unknown> => ({ role: AiRole.ASSISTANT, content });
const toolTurn = (...content: Record<string, unknown>[]): Record<string, unknown> => ({ role: AiRole.TOOL, content });
const result = (output: string, isError = false): Record<string, unknown> => ({ kind: "tool_result", toolUseId: "toolu_01.a", output, isError });

function withPoints(modelId: string, point: Record<string, unknown>): ChatInput {
  return {
    system: AiMessageSchema.parse({ role: AiRole.SYSTEM, content: [text("be brief")] }),
    systemCachePoint: AiCachePointSchema.parse(point),
    messages: [AiMessageSchema.parse(userMessage(text("hi"), point))],
    tools: [AiToolSchema.parse(WEATHER_TOOL)],
    toolsCachePoint: AiCachePointSchema.parse(point),
    settings: AiResolvedTextSettingsSchema.parse({ kind: "text", modelId, maxOutputTokens: 4096, reasoning: "off" }),
  };
}

export const CASES: Readonly<Record<string, ChatInput>> = {
  "plain-text": textContext({ modelId: SONNET_46, system: "be brief", settings: { reasoning: "off", temperature: 0.4, stopSequences: ["END"] } }),
  "cache-points-5m": withPoints(SONNET_46, POINT),
  "cache-points-1h": withPoints(SONNET_46, HOUR),
  "tool-loop-adaptive": textContext({
    modelId: SONNET_46,
    system: "use tools",
    tools: [WEATHER_TOOL],
    settings: { reasoning: "high" },
    messages: [
      userMessage(text("weather?")),
      assistant(signed, text("checking"), call),
      toolTurn(result("sunny")),
      assistant(redacted, call),
      toolTurn(result("boom", true), { kind: "cache_point" }),
      userMessage(text("thanks"), POINT),
    ],
  }),
  "reasoning-budget": textContext({ modelId: SONNET_45, settings: { reasoning: "medium", reasoningBudgetTokens: 2048, maxOutputTokens: 8192 } }),
  "forced-tool": textContext({ modelId: SONNET_46, tools: [WEATHER_TOOL], settings: { reasoning: "off", toolChoice: { any: false, name: "weather" } } }),
  "any-tool": textContext({ modelId: SONNET_46, tools: [WEATHER_TOOL], settings: { reasoning: "off", toolChoice: { any: true, name: null } } }),
  "files": textContext({
    modelId: SONNET_46,
    settings: { reasoning: "off" },
    messages: [
      userMessage(
        text("look"),
        { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: PNG }, name: null },
        { kind: "file", mediaType: "application/pdf", source: { kind: "bytes", data: PDF }, name: "report" },
        { kind: "file", mediaType: "video/mp4", source: { kind: "uri", uri: "s3://bucket/clip.mp4" }, name: null },
      ),
    ],
  }),
  "other-family": textContext({ modelId: "eu.amazon.nova-pro-v1:0", system: "x", settings: { temperature: 0.7, topP: 0.9 } }),
};
