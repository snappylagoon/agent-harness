import { describe, expect, test } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiCall } from "@agent-harness/core/generation/Call";
import type { AiCallRetrying } from "@agent-harness/core/generation/Call";
import { announceRetry } from "@agent-harness/core/generation/Call";
import {
  AiTurnSchema,
  AiStopReason,
  AiUsageSchema,
  aiCallError,
  isAiCallError,
} from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { StreamAssembler, assemble } from "@agent-harness/core/generation/Streaming";
import type { AiDelta, AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";

const USAGE = { inputTokens: 3, outputTokens: 5 };
const generation = (text = "hi"): AiTurn =>
  AiTurnSchema.parse({
    message: aiMessageFromText(AiRole.ASSISTANT, text),
    stopReason: AiStopReason.EndTurn,
    usage: USAGE,
  });

describe("AiTurn", () => {
  test("its message is always from the assistant", () => {
    expect(() =>
      AiTurnSchema.parse({ message: aiMessageFromText(AiRole.USER, "x"), stopReason: "end_turn", usage: USAGE }),
    ).toThrow(/always from the assistant/);
  });

  test("stop_reason tool_use needs a tool_use block, and max_tokens may still carry complete calls", () => {
    const text = aiMessageFromText(AiRole.ASSISTANT, "x");
    expect(() => AiTurnSchema.parse({ message: text, stopReason: "tool_use", usage: USAGE })).toThrow(
      /tool_use with no tool_use content/,
    );
    const calling = AiMessageSchema.parse({
      role: AiRole.ASSISTANT,
      content: [{ kind: "tool_use", toolUseId: "t1", name: "x", input: {} }],
    });
    expect(() => AiTurnSchema.parse({ message: calling, stopReason: "tool_use", usage: USAGE })).not.toThrow();
    expect(() => AiTurnSchema.parse({ message: calling, stopReason: "max_tokens", usage: USAGE })).not.toThrow();
  });

  test("usage counts are never negative and the cache counts default to zero", () => {
    expect(() => AiUsageSchema.parse({ inputTokens: -1, outputTokens: 0 })).toThrow();
    const usage = AiUsageSchema.parse(USAGE);
    expect(usage.cacheReadTokens).toBe(0);
    expect(usage.cacheWriteTokens).toBe(0);
    expect(usage.units).toEqual([]);
  });
});

const text = (index: number, value: string): AiDelta => ({ kind: "text", index, text: value });
const stop = (index: number): AiDelta => ({ kind: "content_stop", index });
const end = (stopReason: AiDelta extends infer D ? (D extends { stopReason: infer R } ? R : never) : never): AiDelta => ({
  kind: "message_stop",
  stopReason,
});
const usageFrame: AiDelta = { kind: "usage", usage: AiUsageSchema.parse(USAGE) };
const toolStart = (index: number, id = "t1"): AiDelta => ({ kind: "tool_use_start", index, toolUseId: id, name: "x" });
const toolInput = (index: number, partialJson: string): AiDelta => ({ kind: "tool_use_input", index, partialJson });

const errorOf = (result: AiTurn | AiCallError): AiCallError => {
  if (!isAiCallError(result)) {
    throw new Error("expected an error");
  }
  return result;
};

describe("StreamAssembler", () => {
  test("adds the deltas up to the generation generate would have returned", () => {
    const result = assemble([
      text(0, "he"),
      text(0, "llo"),
      stop(0),
      toolStart(1),
      toolInput(1, '{"a":'),
      toolInput(1, "1}"),
      stop(1),
      end("tool_use"),
      usageFrame,
    ]);
    expect(isAiCallError(result)).toBe(false);
    const done = result as AiTurn;
    expect(done.stopReason).toBe("tool_use");
    expect(done.message.content.map((part) => part.kind)).toEqual(["text", "tool_use"]);
    expect(done.message.content[1]).toMatchObject({ toolUseId: "t1", input: { a: 1 } });
    expect(done.usage.inputTokens).toBe(3);
  });

  test("a tool call with no input fragments has an empty input", () => {
    const result = assemble([toolStart(0), stop(0), end("tool_use"), usageFrame]) as AiTurn;
    expect(result.message.content[0]).toMatchObject({ input: {} });
  });

  test.each([
    ["max_tokens cut off before any arguments", "max_tokens", "output_truncated", false],
    ["end_turn with no arguments stays an empty object", "end_turn", null, null],
  ] as const)("empty tool arguments: %s", (_name, stopReason, code, retryable) => {
    const result = assemble([toolStart(0), stop(0), end(stopReason), usageFrame]);
    if (code === null) {
      expect(isAiCallError(result)).toBe(false);
      expect((result as AiTurn).message.content[0]).toMatchObject({ kind: "tool_use", input: {} });
      return;
    }
    expect(errorOf(result)).toMatchObject({ kind: "request", code, retryable });
  });

  test("a complete tool call under max_tokens keeps its parsed input", () => {
    const result = assemble([toolStart(0), toolInput(0, '{"command":"ls"}'), stop(0), end("max_tokens"), usageFrame]);
    expect(isAiCallError(result)).toBe(false);
    expect((result as AiTurn).message.content[0]).toMatchObject({ kind: "tool_use", input: { command: "ls" } });
  });

  test("a stream without message_stop, or without its usage frame, is a retryable transport error", () => {
    const noStop = errorOf(assemble([text(0, "x"), stop(0)]));
    expect(noStop).toMatchObject({ kind: "transport", code: "incomplete_stream", retryable: true });
    const noUsage = errorOf(assemble([text(0, "x"), stop(0), end("end_turn")]));
    expect(noUsage).toMatchObject({ kind: "transport", code: "missing_usage", retryable: true });
  });

  test("a text block that never closes is refused", () => {
    expect(errorOf(assemble([text(0, "x"), end("end_turn"), usageFrame])).code).toBe("incomplete_block");
  });

  test("deltas out of order are refused, and the first error spends the assembler", () => {
    const assembler = new StreamAssembler();
    expect(assembler.add(stop(4))?.code).toBe("stream_out_of_order");
    expect(assembler.add(text(0, "x"))?.code).toBe("stream_out_of_order");
    expect(assembler.finish().message ?? "").toContain("never opened");
    expect(errorOf(assemble([usageFrame])).code).toBe("stream_out_of_order");
    expect(errorOf(assemble([end("end_turn"), text(0, "late")])).code).toBe("stream_out_of_order");
    expect(errorOf(assemble([text(0, "a"), toolStart(0)])).code).toBe("stream_out_of_order");
    expect(errorOf(assemble([text(0, "a"), stop(0), text(0, "b")])).code).toBe("stream_out_of_order");
    expect(errorOf(assemble([text(0, "a"), toolInput(0, "{}")])).code).toBe("stream_out_of_order");
  });

  test("malformed tool input is a transport error naming the tool", () => {
    const notJson = errorOf(assemble([toolStart(0), toolInput(0, "{oops"), stop(0), end("tool_use"), usageFrame]));
    expect(notJson.code).toBe("malformed_tool_input");
    const notObject = errorOf(assemble([toolStart(0), toolInput(0, "[1]"), stop(0), end("tool_use"), usageFrame]));
    expect(notObject.message).toContain("not a JSON object");
  });

  test("a tool_use cut off by max_tokens is output_truncated, not retryable, with the call alone as partial", () => {
    const assembler = new StreamAssembler({ maxOutputTokens: 50 });
    for (const delta of [
      { kind: "reasoning", index: 0, text: "thinking" } as AiDelta,
      stop(0),
      toolStart(1),
      toolInput(1, '{"a'),
      end("max_tokens"),
      usageFrame,
    ]) {
      assembler.add(delta);
    }
    const error = errorOf(assembler.finish());
    expect(error).toMatchObject({ kind: "request", code: "output_truncated", retryable: false });
    expect(error.message).toContain("of a cap of 50");
    expect(error.message).toContain("after 5 output tokens");
    expect(error.message).toContain("reasoning included");
    expect(error.partial?.content).toEqual([{ kind: "tool_use", toolUseId: "t1", name: "x", input: {} }]);
  });

  test("a context_window stop is context_window_exceeded whatever arrived", () => {
    const error = errorOf(assemble([text(0, "x"), stop(0), end("context_window"), usageFrame]));
    expect(error).toMatchObject({ kind: "request", code: "context_window_exceeded", retryable: false });
    expect(error.message).toContain("3 input and 5 output tokens");
  });

  test("an empty answer is one empty text part, and an empty reasoning block with nothing to replay is dropped", () => {
    const result = assemble([{ kind: "reasoning", index: 0 } as AiDelta, stop(0), end("end_turn"), usageFrame]) as AiTurn;
    expect(result.message.content).toEqual([{ kind: "text", text: "" }]);
  });

  test("a reasoning block keeps its signature and redacted data", () => {
    const result = assemble([
      { kind: "reasoning", index: 0, text: "a", signature: "sig" } as AiDelta,
      { kind: "reasoning", index: 0, text: "b", redactedData: "red" } as AiDelta,
      stop(0),
      end("end_turn"),
      usageFrame,
    ]) as AiTurn;
    expect(result.message.content[0]).toMatchObject({ kind: "reasoning", text: "ab", signature: "sig", redactedData: "red" });
  });

  test("an inconsistent assembly is a transport error", () => {
    const error = errorOf(assemble([text(0, "x"), stop(0), end("tool_use"), usageFrame]));
    expect(error.code).toBe("inconsistent_stream");
  });

  test("partial() is the text and reasoning so far, and leaves a tool call out", () => {
    const assembler = new StreamAssembler();
    assembler.add(text(0, "so "));
    assembler.add(text(0, "far"));
    assembler.add(toolStart(1));
    expect(assembler.partial()?.content).toEqual([{ kind: "text", text: "so far" }]);
    expect(new StreamAssembler().partial()).toBeNull();
  });
});

const scripted =
  (events: readonly AiStreamEvent[]) =>
  async function* (started: (notice: never) => Promise<void>): AsyncGenerator<AiStreamEvent> {
    void started;
    yield* events;
  };

const hanging = (log: string[]) =>
  async function* (_started: unknown, signal: AbortSignal): AsyncGenerator<AiStreamEvent> {
    try {
      yield text(0, "so far");
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    } finally {
      log.push("provider stopped");
    }
  };

describe("AiCall", () => {
  test("await it for the terminal value, and again for the same value", async () => {
    const call = new AiCall(scripted([text(0, "x"), generation("done")]));
    const first = await call;
    expect(isAiCallError(first)).toBe(false);
    expect(await call).toBe(first);
    expect(call.done).toBe(true);
  });

  test("iterate it for the deltas, then the value, last", async () => {
    const call = new AiCall(scripted([text(0, "a"), text(0, "b"), generation()]));
    const seen: string[] = [];
    for await (const event of call) {
      seen.push("kind" in event && typeof event.kind === "string" ? event.kind : "terminal");
    }
    expect(seen).toEqual(["text", "text", "terminal"]);
  });

  test("hooks fire in order and exactly one ending fires", async () => {
    const log: string[] = [];
    const call = new AiCall(async function* (started) {
      await started({ address: "p:m" } as never);
      yield text(0, "x");
      yield generation();
    })
      .onStarted(() => {
        log.push("started");
      })
      .onDelta(async () => {
        log.push("delta");
      })
      .onEnded(() => {
        log.push("ended");
      })
      .onError(() => {
        log.push("error");
      })
      .onCanceled(() => {
        log.push("canceled");
      });
    await call;
    expect(log).toEqual(["started", "delta", "ended"]);
  });

  test("an error value fires error, and a refusal fires no started", async () => {
    const log: string[] = [];
    const refusal = aiCallError({ kind: AiCallErrorKind.Request, code: "nope", message: "no", retryable: false });
    const call = new AiCall(scripted([refusal]))
      .onStarted(() => {
        log.push("started");
      })
      .onError((error) => {
        log.push(`error:${error.code}`);
      })
      .onEnded(() => {
        log.push("ended");
      });
    expect(await call).toBe(refusal);
    expect(log).toEqual(["error:nope"]);
  });

  test("a hook that throws is logged and never stops the call", async () => {
    const call = new AiCall(scripted([generation()])).onEnded(() => {
      throw new Error("broken observer");
    });
    const originalError = console.error;
    console.error = () => undefined;
    try {
      expect(isAiCallError(await call)).toBe(false);
    } finally {
      console.error = originalError;
    }
  });

  test("hooks attach before the call runs, and a call runs once", async () => {
    const call = new AiCall(scripted([generation()]));
    await call;
    expect(() => call.onDelta(() => undefined)).toThrow(/before the call runs/);
    expect(() => call[Symbol.asyncIterator]()).toThrow(/runs once/);
  });

  test("a second await while it runs shares the value", async () => {
    const call = new AiCall(scripted([text(0, "x"), generation()]));
    const [a, b] = await Promise.all([call.wait(), call.wait()]);
    expect(a).toBe(b);
  });

  test("iterating a call someone else is driving is refused", async () => {
    const call = new AiCall(scripted([generation()]));
    const iterator = call[Symbol.asyncIterator]();
    expect(() => call[Symbol.asyncIterator]()).toThrow(/one consumer at a time/);
    await iterator.return?.();
  });

  test("a consumer may break out and await the rest", async () => {
    const call = new AiCall(scripted([text(0, "a"), text(0, "b"), generation()]));
    for await (const event of call) {
      void event;
      break;
    }
    expect(isAiCallError(await call)).toBe(false);
  });

  test("a binding that throws ends the call as binding_raised, firing error", async () => {
    const log: string[] = [];
    const call = new AiCall(async function* () {
      yield text(0, "x");
      throw new Error("boom");
    }).onError((error) => {
      log.push(error.code);
    });
    const originalError = console.error;
    console.error = () => undefined;
    try {
      const result = errorOf(await call);
      expect(result).toMatchObject({ kind: "transport", code: "binding_raised", retryable: false });
      expect(result.message).toContain("boom");
      expect(log).toEqual(["binding_raised"]);
    } finally {
      console.error = originalError;
    }
  });

  test("a binding that stops without its terminal value, or yields junk, is a broken binding", async () => {
    const originalError = console.error;
    console.error = () => undefined;
    try {
      expect(errorOf(await new AiCall(scripted([text(0, "x")]))).code).toBe("binding_incomplete");
      expect(errorOf(await new AiCall(scripted([{ nonsense: 1 } as never]))).code).toBe("binding_unexpected");
    } finally {
      console.error = originalError;
    }
  });

  test("cancel before it runs sends nothing, and fires canceled without started", async () => {
    const log: string[] = [];
    let ran = false;
    const call = new AiCall(async function* (started) {
      ran = true;
      await started({} as never);
      yield generation();
    })
      .onStarted(() => {
        log.push("started");
      })
      .onCanceled((error) => {
        log.push(`canceled:${error.message}`);
      });
    expect(call.cancel("not now")).toBe(true);
    expect(call.cancel("again")).toBe(false);
    const result = errorOf(await call);
    expect(result).toMatchObject({ kind: "canceled", code: "canceled", retryable: false, message: "not now" });
    expect(ran).toBe(false);
    expect(call.canceled).toBe(true);
    expect(log).toEqual(["canceled:not now"]);
  });

  test("cancel stops a call waiting on its provider, and the partial holds what was streamed", async () => {
    const log: string[] = [];
    const call = new AiCall(hanging(log))
      .onCanceled(() => {
        log.push("canceled");
      })
      .onEnded(() => {
        log.push("ended");
      });
    const events: AiStreamEvent[] = [];
    const reading = (async () => {
      for await (const event of call) {
        events.push(event);
      }
    })();
    await Bun.sleep(5);
    expect(call.cancel("user pressed stop")).toBe(true);
    await reading;
    const last = events[events.length - 1]!;
    expect(last).toMatchObject({ kind: "canceled", partial: { content: [{ kind: "text", text: "so far" }] } });
    expect(log).toEqual(["provider stopped", "canceled"]);
    expect(call.cancel("late")).toBe(false);
  });

  test("cancel works on an awaited call, and after the end it does nothing", async () => {
    const log: string[] = [];
    const call = new AiCall(hanging(log));
    const waiting = call.wait();
    await Bun.sleep(5);
    call.cancel();
    const result = errorOf(await waiting);
    expect(result.kind).toBe("canceled");
    expect(result.message).toBe("the call was canceled");
    expect(call.cancel()).toBe(false);

    const finished = new AiCall(scripted([generation()]));
    await finished;
    expect(finished.cancel()).toBe(false);
    expect(finished.canceled).toBe(false);
  });

  test("closing the iterator stops the call and records canceled", async () => {
    const log: string[] = [];
    const call = new AiCall(hanging(log));
    const iterator = call[Symbol.asyncIterator]();
    await iterator.next();
    await call.aclose();
    expect(call.canceled).toBe(true);
    expect(log).toEqual(["provider stopped"]);
  });

  test("a binding announces a retry to the call being driven, and nowhere else", async () => {
    const notices: AiCallRetrying[] = [];
    const notice: AiCallRetrying = {
      attempt: 1,
      delay: 0.5,
      error: aiCallError({ kind: AiCallErrorKind.Throttle, code: "slow", message: "slow", retryable: true }),
    };
    const call = new AiCall(async function* () {
      await announceRetry(notice);
      yield generation();
    }).onRetry((value) => {
      notices.push(value);
    });
    await call;
    expect(notices).toEqual([notice]);
    await announceRetry(notice);
    expect(notices).toHaveLength(1);
  });
});
