import { describe, expect, test } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { AiCall, aiCallError, isAiCallError } from "@agent-harness/core/generation/index";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import type { AiCallStarted, AiTurn } from "@agent-harness/core/generation/index";
import { AiTextDeltaSchema } from "@agent-harness/core/generation/Streaming";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { withCachePoint } from "@agent-harness/agent/engine/Caching";
import { callModel } from "@agent-harness/agent/engine/ModelCall";
import { AiModelPurpose } from "@agent-harness/agent/events/Kinds";
import { SETTINGS, ScriptedGenerator, agentContext, answer, eventsOf, recordingStep } from "./EngineSupport";
import { aiAgentContextToContext } from "@agent-harness/agent/records/Context";
import type { ModelInput } from "@agent-harness/agent/records/ModelInput";

function requestOf(): ModelInput {
  const built = aiAgentContextToContext(agentContext());
  if (isAiCallError(built)) {
    throw new Error(built.message);
  }
  return built;
}

/** A model that streams: its `AiCall` announces itself, sends text deltas, and ends with `finish`. */
class Streaming implements IAiGenerator {
  constructor(
    private readonly pieces: readonly string[],
    private readonly finish: () => AiTurn | ReturnType<typeof aiCallError>,
    private readonly between: () => Promise<void> = async () => undefined,
  ) {}

  async capabilities(): Promise<ReturnType<typeof textInTextOut>> {
    return textInTextOut({ contextTokens: 100_000, outputTokens: 4096 });
  }

  async textSettings(): Promise<never> {
    throw new Error("unused");
  }

  generate(): never {
    throw new Error("this model streams");
  }

  stream(request: ChatRequest): AiCall {
    const pieces = this.pieces;
    const finish = this.finish;
    const between = this.between;
    return new AiCall(async function* (started: (notice: AiCallStarted) => Promise<void>): AsyncGenerator<AiStreamEvent> {
      await started({
        address: "test:m",
        providerId: "test",
        wireId: "m-wire",
        kind: "text",
        stream: true,
        request,
        at: new Date(),
        messageId: "msg-1",
        caller: null,
      });
      for (const [index, text] of pieces.entries()) {
        yield AiTextDeltaSchema.parse({ index: 0, text });
        if (index === 0) {
          await between();
        }
      }
      yield finish();
    });
  }
}

describe("one model call, as the loop makes it", () => {
  test("announces the call from the client's own start, streams its deltas, and reports the answer", async () => {
    const generator = new Streaming(["Hel", "lo."], () => answer("Hello."));
    const { step, events } = recordingStep(generator);

    const result = await callModel(step, requestOf(), { pass: 1, purpose: AiModelPurpose.Turn, node: "generate" });

    expect(isAiCallError(result)).toBe(false);
    const requested = eventsOf(events, "model.requested");
    expect(requested).toHaveLength(1);
    expect([requested[0]?.providerId, requested[0]?.wireId, requested[0]?.messageId]).toEqual(["test", "m-wire", "msg-1"]);
    const deltas = eventsOf(events, "model.delta");
    expect(deltas.map((event) => event.messageId)).toEqual(["msg-1"]);
    // pieces that arrive together are one event (DeltaBatcher.ts); the text is the same
    expect(deltas.map((event) => (event.delta.kind === "text" ? event.delta.text : ""))).toEqual(["Hello."]);
    expect(eventsOf(events, "model.generated")).toHaveLength(1);
    const order = events.map((event) => event.kind).filter((kind) => kind.startsWith("model."));
    expect(order).toEqual(["model.requested", "model.delta", "model.generated"]);
  });

  test("a generator that announces nothing gets model.requested from the loop, before the call", async () => {
    const { step, events } = recordingStep(new ScriptedGenerator(answer("ok")), { extra: { stream: false } });

    await callModel(step, requestOf(), { pass: 2, purpose: AiModelPurpose.Turn, node: "generate" });

    const requested = eventsOf(events, "model.requested");
    expect(requested).toHaveLength(1);
    expect([requested[0]?.address, requested[0]?.step, requested[0]?.providerId]).toEqual([SETTINGS.modelId, 2, null]);
  });

  test("a failure is model.failed before it is returned, unless the caller will ask again", async () => {
    const failure = aiCallError({ kind: AiCallErrorKind.Request, code: "bad", message: "the model said no", retryable: false });
    const loud = recordingStep(new ScriptedGenerator(failure));
    const quiet = recordingStep(new ScriptedGenerator(failure));

    const one = await callModel(loud.step, requestOf(), { pass: 1, purpose: AiModelPurpose.Turn, node: "generate" });
    const two = await callModel(quiet.step, requestOf(), {
      pass: 1,
      purpose: AiModelPurpose.Turn,
      node: "generate",
      retryWithout: () => true,
    });

    expect([isAiCallError(one), isAiCallError(two)]).toEqual([true, true]);
    expect(eventsOf(loud.events, "model.failed")).toHaveLength(1);
    expect(eventsOf(quiet.events, "model.failed")).toEqual([]);
  });

  test("a cancel stops the model mid-stream: returned as canceled, never announced as a failure", async () => {
    let step: ReturnType<typeof recordingStep>["step"] | null = null;
    const generator = new Streaming(["one", "two", "three"], () => answer("never"), async () => {
      step?.cancellation.cancel("stop");
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    });
    const recorded = recordingStep(generator);
    step = recorded.step;

    const result = await callModel(step, requestOf(), { pass: 1, purpose: AiModelPurpose.Turn, node: "generate" });

    expect(isAiCallError(result) && result.kind).toBe(AiCallErrorKind.Canceled);
    expect(eventsOf(recorded.events, "model.failed")).toEqual([]);
    expect(eventsOf(recorded.events, "model.generated")).toEqual([]);
  });

  test("a stream that ends without its terminal value is a transport error", async () => {
    const generator: IAiGenerator = {
      capabilities: async () => textInTextOut({ contextTokens: 1000, outputTokens: 100 }),
      textSettings: async () => {
        throw new Error("unused");
      },
      generate: () => {
        throw new Error("unused");
      },
      stream: async function* (): AsyncGenerator<AiStreamEvent> {
        yield AiTextDeltaSchema.parse({ index: 0, text: "half" });
      },
    };
    const { step } = recordingStep(generator);

    const result = await callModel(step, requestOf(), { pass: 1, purpose: AiModelPurpose.Turn, node: "generate" });

    expect(isAiCallError(result) && result.code).toBe("stream_incomplete");
  });

  test("with thinking tags on, what is inside streams as reasoning and the transcript is left as written", async () => {
    const text = "<thinking>hmm</thinking>Done.";
    const generator = new Streaming(["<thin", "king>hmm</thin", "king>Do", "ne."], () => answer(text));
    const { step, events } = recordingStep(generator, { extra: { thinkingTags: true } });

    const result = await callModel(step, requestOf(), { pass: 1, purpose: AiModelPurpose.Turn, node: "generate" });

    const pieces = eventsOf(events, "model.delta").map((event) => `${event.delta.kind}:${"text" in event.delta ? event.delta.text : ""}`);
    expect(pieces.join("|")).toBe("reasoning:hmm|text:Done.");
    expect(!isAiCallError(result) && result.message.content[0]).toMatchObject({ text });
  });
});

describe("a cache point where the stable prefix ends", () => {
  async function pointsOf(generator: IAiGenerator, caching = true): Promise<number[]> {
    const { step } = recordingStep(generator, { extra: { promptCaching: caching } });
    const sent = await withCachePoint(requestOf(), step);
    return sent.messages.map((message) => message.content.filter((part) => part.kind === "cache_point").length);
  }

  test("goes on the last user message, in the request only", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    const original = requestOf();
    const { step } = recordingStep(generator);

    const sent = await withCachePoint(original, step);

    expect(sent.messages.at(-1)?.content.at(-1)?.kind).toBe("cache_point");
    expect(original.messages.at(-1)?.content.some((part) => part.kind === "cache_point")).toBe(false);
  });

  test("is left out when caching is off, or the model takes none", async () => {
    expect(await pointsOf(new ScriptedGenerator(answer("ok")), false)).toEqual([0]);
    const none: IAiGenerator = {
      capabilities: async () => textInTextOut({ contextTokens: 1000, outputTokens: 100, cachePoints: false }),
      textSettings: async () => {
        throw new Error("unused");
      },
      generate: () => {
        throw new Error("unused");
      },
      stream: () => {
        throw new Error("unused");
      },
    };
    expect(await pointsOf(none)).toEqual([0]);
  });

  test("a model whose card cannot be read is sent the request as it was", async () => {
    const unknown: IAiGenerator = {
      capabilities: async () => aiCallError({ kind: AiCallErrorKind.Request, code: "unknown_model", message: "no such model", retryable: false }),
      textSettings: async () => {
        throw new Error("unused");
      },
      generate: () => {
        throw new Error("unused");
      },
      stream: () => {
        throw new Error("unused");
      },
    };

    expect(await pointsOf(unknown)).toEqual([0]);
  });

  test("a model that refuses one after tool results gets it on the person's message instead", async () => {
    const refusing: IAiGenerator = {
      capabilities: async () => textInTextOut({ contextTokens: 1000, outputTokens: 100, cachePoints: true, cacheAfterToolResults: false }),
      textSettings: async () => {
        throw new Error("unused");
      },
      generate: () => {
        throw new Error("unused");
      },
      stream: () => {
        throw new Error("unused");
      },
    };
    const { step } = recordingStep(refusing);
    const request = {
      ...requestOf(),
      messages: [
        aiMessageFromText(AiRole.USER, "ask"),
        { id: null, role: AiRole.ASSISTANT, content: [{ kind: "tool_use" as const, toolUseId: "tu-1", name: "x", input: {} }], caller: null },
        { id: null, role: AiRole.TOOL, content: [{ kind: "tool_result" as const, toolUseId: "tu-1", output: "r", isError: false }], caller: null },
      ],
    };

    const sent = await withCachePoint(request as ModelInput, step);

    const marked = sent.messages.map((message) => message.content.some((part) => part.kind === "cache_point"));
    expect(marked).toEqual([true, false, false]);
  });
});
