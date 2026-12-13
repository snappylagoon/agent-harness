import { describe, expect, test } from "bun:test";

import { BedrockConverseBinding } from "@agent-harness/core/bindings/bedrock/Binding";
import type { IBedrockRuntime } from "@agent-harness/core/bindings/bedrock/Binding";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { chatGenerate, textContext } from "./BindingsSupport";

const PROTOCOL = "bedrock_converse";

type Frame = Record<string, unknown>;

const USAGE = { inputTokens: 10, outputTokens: 4 };

/** A runtime that answers each `send` with the next scripted attempt: its events, or the exception it raises. */
function runtime(...attempts: (Frame[] | Error)[]): IBedrockRuntime & { sent: number } {
  const fake = {
    sent: 0,
    async send(): Promise<unknown> {
      const attempt = attempts[Math.min(fake.sent, attempts.length - 1)]!;
      fake.sent += 1;
      if (attempt instanceof Error) {
        throw attempt;
      }
      return {
        stream: (async function* () {
          yield* attempt;
        })(),
      };
    },
  };
  return fake;
}

function serviceError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name, $fault: "client" });
}

const binding = (client: IBedrockRuntime) => new BedrockConverseBinding("eu-west-1", { client, clock: new ManualClock(), attempts: 3 });
const answer = (...frames: Frame[]): Frame[] => [{ messageStart: { role: "assistant" } }, ...frames];
const finish = (stopReason: string, usage: Frame = USAGE): Frame[] => [{ messageStop: { stopReason } }, { metadata: { usage } }];

describe("the Bedrock binding is transport plus the converter", () => {
  test("text, a tool call and the usage come back as one generation", async () => {
    const events = answer(
      { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "hi" } } },
      { contentBlockStart: { contentBlockIndex: 1, start: { toolUse: { toolUseId: "t1", name: "get_weather" } } } },
      { contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input: "{\"city\":\"Lisbon\"}" } } } },
      ...finish("tool_use", { ...USAGE, cacheReadInputTokens: 6 }),
    );
    const result = (await chatGenerate(binding(runtime(events)), textContext(), PROTOCOL)) as AiTurn;
    expect(result.stopReason).toBe(AiStopReason.ToolUse);
    expect(result.message.content.map((part) => part.kind)).toEqual(["text", "tool_use"]);
    expect(result.usage).toMatchObject({ inputTokens: 10, outputTokens: 4, cacheReadTokens: 6 });
  });

  test("signed and redacted reasoning keep their signature and bytes", async () => {
    const events = answer(
      { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: "think" } } } },
      { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: "sig" } } } },
      { contentBlockDelta: { contentBlockIndex: 1, delta: { reasoningContent: { redactedContent: new Uint8Array([1, 2, 3]) } } } },
      { contentBlockDelta: { contentBlockIndex: 2, delta: { text: "ok" } } },
      ...finish("end_turn"),
    );
    const result = (await chatGenerate(binding(runtime(events)), textContext(), PROTOCOL)) as AiTurn;
    const reasoning = result.message.content.filter((part) => part.kind === "reasoning");
    expect(reasoning).toMatchObject([{ text: "think", signature: "sig" }, { redactedData: Buffer.from([1, 2, 3]).toString("base64") }]);
  });

  test("the 1-hour cache writes are read off the raw usage", async () => {
    const usage = { ...USAGE, cacheWriteInputTokens: 300, cacheDetails: [{ ttl: "5m", inputTokens: 200 }, { ttl: "1h", inputTokens: 100 }] };
    const result = (await chatGenerate(binding(runtime(answer(...finish("end_turn", usage)))), textContext(), PROTOCOL)) as AiTurn;
    expect(result.usage).toMatchObject({ cacheWriteTokens: 300, cacheWrite1hTokens: 100 });
  });

  test("a window stop is context_window_exceeded", async () => {
    const result = (await chatGenerate(binding(runtime(answer(...finish("model_context_window_exceeded")))), textContext(), PROTOCOL)) as AiTurn;
    expect(isAiCallError(result) ? result.code : result.stopReason).toBe(AiErrorCode.ContextWindowExceeded);
  });

  test("a stream that ends before the usage is an error, never a quiet success", async () => {
    const result = await chatGenerate(binding(runtime(answer({ messageStop: { stopReason: "end_turn" } }))), textContext(), PROTOCOL);
    expect(isAiCallError(result)).toBe(true);
  });
});

describe("the Bedrock binding classifies a failure by the converter's error map", () => {
  test.each([
    ["ThrottlingException", "slow", AiCallErrorKind.Throttle, true],
    ["ModelTimeoutException", "late", AiCallErrorKind.Transport, true],
    ["AccessDeniedException", "no", AiCallErrorKind.Request, false],
    ["ValidationException", "Input is too long for requested model", AiCallErrorKind.Request, false],
  ])("%s", async (name, message, kind, retried) => {
    const client = runtime(serviceError(name, message));
    const result = await chatGenerate(binding(client), textContext(), PROTOCOL);
    expect(result).toMatchObject({ kind, retryable: retried });
    expect(client.sent).toBe(retried ? 3 : 1);
    if (message.includes("too long")) {
      expect((result as { code: string }).code).toBe(AiErrorCode.ContextOverflow);
    }
  });

  test("a modelled exception inside the stream, and a malformed stop, are retried errors", async () => {
    const inStream = runtime(answer({ throttlingException: { message: "slow" } }));
    expect(await chatGenerate(binding(inStream), textContext(), PROTOCOL)).toMatchObject({ kind: AiCallErrorKind.Throttle, code: "ThrottlingException" });
    expect(inStream.sent).toBe(3);
    const malformed = runtime(answer(...finish("malformed_tool_use")));
    expect(await chatGenerate(binding(malformed), textContext(), PROTOCOL)).toMatchObject({ kind: AiCallErrorKind.Transport, code: "malformed_tool_use", retryable: true });
  });

  test("a retry that finds a good answer returns it", async () => {
    const client = runtime(serviceError("ThrottlingException", "slow"), answer({ contentBlockDelta: { contentBlockIndex: 0, delta: { text: "ok" } } }, ...finish("end_turn")));
    const result = (await chatGenerate(binding(client), textContext(), PROTOCOL)) as AiTurn;
    expect(result.message.content).toMatchObject([{ kind: "text", text: "ok" }]);
    expect(client.sent).toBe(2);
  });
});
