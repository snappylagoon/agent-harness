/**
 * `callModel`: one model call, as the loop makes it: announced, cancelable, streamed or not, and reported.
 *
 * Every node that asks a model does it here, so the call means the same thing to a subscriber wherever it came from:
 * The call is made from a `ModelInput`, the stored form (a stored file is still a reference): the stored files are resolved to
 * bytes, the input is built into a `ChatRequest` (`toChatRequest`) and the client answers with an `AiTurn`.
 * `model.requested` (from `AiCall.onStarted` when the generator is `AiClient`, so it carries the provider, the wire id and
 * the id the answer will have; a generator that announces nothing gets it emitted before the call, with what the loop
 * knows), `model.retrying`, `model.delta` for a stream, and then `model.generated` or `model.failed`. `purpose` says why
 * the call was made and `node` which node made it.
 *
 * While the call runs it is registered with `step.cancellation`, so `run.cancel()` stops the model rather than waiting for
 * an answer nobody reads: the call ends `canceled`, its partial is discarded, nothing enters the transcript, and the
 * partial's tokens are not counted, because a stream cut short reports no usage and spend is never guessed. A cancel is
 * returned, and not announced as a failure.
 */

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  isAiCallError,
  type AiTurn,
  carriesStoredFile,
  resolveStoredFiles,
  roughContextComponents,
  toChatRequest,
  type AiSystemPart,
  type IAiGenerator,
  AiErrorCode,
  AiCall,
  type AiStreamEvent,
} from "@agent-harness/core";
import { acloseQuietly, aiCallError, aiMessagesAnswering, isAiTurn } from "@agent-harness/core/generation/index";
import type { AiCallRetrying, AiCallStarted } from "@agent-harness/core/generation/index";

import { AiReasoningDeltaSchema, AiTextDeltaSchema } from "@agent-harness/core/generation/Streaming";
import { span } from "@agent-harness/core/Tracing";
import {
  AiModelDeltaEvent,
  AiModelFailedEvent,
  AiModelGeneratedEvent,
  AiModelRequestedEvent,
  AiModelRetryingEvent,
} from "../events/Kinds";
import type { AiModelPurpose } from "../events/Kinds";
import { type AiSlot, logStreamWait, maxModelStreams, modelStreamSlots } from "../Slots";
import type { ModelInput } from "../records/ModelInput";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";
import { DeltaBatcher } from "./DeltaBatcher";
import { ThinkingSplitter } from "./Thinking";

/** The chat request a generator is called with (`toChatRequest`'s value). */
type ChatRequest = Parameters<IAiGenerator["generate"]>[0];

/** What `AiCall.onStarted` told this call: the id the answer's message will carry. */
type Announced = { messageId: string | null };

/**
 * Make one call with `request` and report it. The answer, or the error that ended it: a cancel is an error of kind
 * `canceled` and is not announced; any other failure is `model.failed` before it is returned, unless `retryWithout` says
 * the caller will ask again and the failure is not worth announcing.
 */
export async function callModel(
  step: AiGraphStep,
  request: ModelInput,
  options: {
    pass: number;
    purpose: AiModelPurpose;
    node: string;
    retryWithout?: ((error: AiCallError) => boolean) | null;
    /** The named pieces of the system text (skills, instructions), so the request's composition names them. */
    systemParts?: readonly AiSystemPart[];
  },
): Promise<AiTurn | AiCallError> {
  const { pass, purpose, node } = options;
  const retryWithout = options.retryWithout ?? null;
  const compose = (context: ModelInput) => roughContextComponents(context, options.systemParts ?? []);
  const announced: Announced = { messageId: null };

  const started = async (call: AiCallStarted): Promise<void> => {
    announced.messageId = call.messageId;
    await emitEvent(step, AiModelRequestedEvent, {
      step: pass,
      purpose,
      node,
      address: call.address,
      providerId: call.providerId,
      wireId: call.wireId,
      messageId: call.messageId,
      context: request,
      composition: compose(request),
    });
  };

  const retrying = async (notice: AiCallRetrying): Promise<void> => {
    await emitEvent(step, AiModelRetryingEvent, {
      step: pass,
      purpose,
      node,
      attempt: notice.attempt,
      delayS: notice.delay,
      error: notice.error,
    });
  };

  const announce = async (pending: unknown): Promise<void> => {
    if (pending instanceof AiCall) {
      pending.onStarted(started);
      pending.onRetry(retrying);
    } else {
      await emitEvent(step, AiModelRequestedEvent, {
        step: pass,
        purpose,
        node,
        address: request.settings.modelId,
        context: request,
        composition: compose(request),
      });
    }
    step.cancellation.holding(pending);
  };

  const attributes = {
    "agent_kit.model": request.settings.modelId,
    "agent_kit.purpose": String(purpose),
    "agent_kit.node": node,
  };
  const result = await span("model.call", attributes, async (current) => {
    const made = await makeCall(step, request, announce, announced);
    if (isAiCallError(made)) {
      current.set("agent_kit.error", made.code);
    } else {
      current.set("agent_kit.tokens.input", made.usage.inputTokens);
      current.set("agent_kit.tokens.output", made.usage.outputTokens);
    }
    return made;
  });

  if (isAiCallError(result)) {
    if (result.kind !== AiCallErrorKind.Canceled && !(retryWithout !== null && retryWithout(result))) {
      await emitEvent(step, AiModelFailedEvent, { step: pass, purpose, node, error: result });
    }
    return result;
  }
  await emitEvent(step, AiModelGeneratedEvent, {
    step: pass,
    purpose,
    node,
    generation: result,
    address: request.settings.modelId,
  });
  return result;
}

/** One batch as one event. The piece is built here from its schema, so the emitter need not check the event again. */
async function delta(step: AiGraphStep, announced: Announced, kind: string, index: number, text: string): Promise<void> {
  const piece = kind === "reasoning" ? AiReasoningDeltaSchema.parse({ index, text }) : AiTextDeltaSchema.parse({ index, text });
  await step.emit.emit(AiModelDeltaEvent, { messageId: announced.messageId, delta: piece }, { validated: true });
}

/**
 * The input as the chat request the client is sent: each stored file resolved on the way (never in the stored input or in
 * `model.requested`), then built by core's `toChatRequest`. What will not convert is the `invalid_context` error, returned.
 */
async function chatRequestOf(step: AiGraphStep, input: ModelInput): Promise<ChatRequest | AiCallError> {
  let messages = input.messages;
  if (step.files !== null && carriesStoredFile(messages)) {
    const capabilities = await step.generator.capabilities(input.settings.modelId);
    if (isAiCallError(capabilities)) {
      return capabilities;
    }
    const resolved = await resolveStoredFiles(messages, step.files, capabilities);
    if (isAiCallError(resolved)) {
      return resolved;
    }
    messages = resolved.messages;
  }
  const built = toChatRequest({ ...input, messages });
  if (!built.ok) {
    return aiCallError({
      kind: AiCallErrorKind.Request,
      code: AiErrorCode.InvalidContext,
      message: `${built.error.field}: ${built.error.message}`,
      retryable: false,
    });
  }
  return built.value;
}

/** The call itself, streamed or not, held where a cancel reaches it. */
async function makeCall(
  step: AiGraphStep,
  input: ModelInput,
  announce: (pending: unknown) => Promise<void>,
  announced: Announced,
): Promise<AiTurn | AiCallError> {
  let slot: AiSlot | null = null;
  try {
    const request = await chatRequestOf(step, input);
    if (isAiCallError(request)) {
      return request;
    }
    // the host holds only so many model streams open at once; a cancel while this call waits ends the wait
    const waiting = new AbortController();
    void step.cancellation.wait().then(() => waiting.abort());
    slot = await modelStreamSlots.acquire(maxModelStreams(), waiting.signal);
    if (slot === null) {
      return aiCallError({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, message: step.cancellation.requested ?? "canceled", retryable: false });
    }
    logStreamWait(slot.waitedMs, modelStreamSlots.running, modelStreamSlots.waiting);
    const options = { caller: aiMessagesAnswering(input.messages) };
    if (step.stream) {
      const streamed = step.generator.stream(request, options);
      await announce(streamed);
      return await drain(streamed, step, announced);
    }
    const awaited = step.generator.generate(request, options);
    await announce(awaited);
    return await awaited;
  } finally {
    slot?.release();
    step.cancellation.released();
  }
}

/** Every delta to `model.delta`, then the terminal value the stream ends with. */
async function drain(
  pending: AsyncIterable<AiStreamEvent>,
  step: AiGraphStep,
  announced: Announced,
): Promise<AiTurn | AiCallError> {
  let terminal: AiTurn | AiCallError | null = null;
  const splitter = step.thinkingTags ? new ThinkingSplitter() : null;
  const events = pending[Symbol.asyncIterator]();
  // many small pieces become fewer events: same text, same order (DeltaBatcher.ts)
  const batcher = new DeltaBatcher((kind, index, text) => delta(step, announced, kind, index, text));
  const addSplit = async (pieces: ReturnType<ThinkingSplitter["flush"]>, index: number): Promise<void> => {
    for (const [kind, text] of pieces) {
      await batcher.add(kind === "reasoning" ? "reasoning" : "text", index, text);
    }
  };
  try {
    for (;;) {
      const next = await events.next();
      if (next.done === true) {
        break;
      }
      const event = next.value;
      if (isAiTurn(event) || isAiCallError(event)) {
        terminal = event;
      } else if (splitter !== null && event.kind === "text") {
        await addSplit(splitter.feed(event.text), event.index);
      } else if (splitter === null && DeltaBatcher.joins(event)) {
        await batcher.add(event.kind, event.index, event.text);
      } else {
        if (splitter !== null) {
          // a tool call or a block starts: the text before it is complete
          await addSplit(splitter.flush(), "index" in event ? event.index : 0);
        }
        await batcher.settle();
        await emitEvent(step, AiModelDeltaEvent, { messageId: announced.messageId, delta: event });
      }
    }
    if (splitter !== null) {
      await addSplit(splitter.flush(), 0);
    }
    await batcher.settle();
  } finally {
    await batcher.close();
    // a sink that threw stops the model, not only the loop
    await acloseQuietly(events);
  }
  if (terminal === null) {
    return aiCallError({
      kind: AiCallErrorKind.Transport,
      code: AiErrorCode.StreamIncomplete,
      message: "the stream ended without its terminal value",
      retryable: false,
    });
  }
  return terminal;
}
