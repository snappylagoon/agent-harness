
import { requestShape } from "../records/RequestShape";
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
import { modelAdmission } from "../ModelAdmission";
import { type AiSlot, logStreamWait, maxModelStreams, modelStreamSlots } from "../Slots";
import type { ModelInput } from "../records/ModelInput";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";
import { DeltaBatcher } from "./DeltaBatcher";
import { ThinkingSplitter } from "./Thinking";

type ChatRequest = Parameters<IAiGenerator["generate"]>[0];

type Announced = { messageId: string | null; requestedAt: number | null; firstTokenMs: number | null; slotWaitMs: number | null };

export async function callModel(
  step: AiGraphStep,
  request: ModelInput,
  options: {
    pass: number;
    purpose: AiModelPurpose;
    node: string;
    retryWithout?: ((error: AiCallError) => boolean) | null;
    systemParts?: readonly AiSystemPart[];
  },
): Promise<AiTurn | AiCallError> {
  const { pass, purpose, node } = options;
  const retryWithout = options.retryWithout ?? null;
  const compose = (context: ModelInput) => roughContextComponents(context, options.systemParts ?? []);
  const sent = options.systemParts !== undefined && options.systemParts.length > 0 ? options.systemParts : null;
  const announced: Announced = { messageId: null, requestedAt: null, firstTokenMs: null, slotWaitMs: null };

  const started = async (call: AiCallStarted, resolved: ModelInput): Promise<void> => {
    announced.messageId = call.messageId;
    announced.requestedAt = Date.now();
    await emitEvent(step, AiModelRequestedEvent, {
      step: pass,
      purpose,
      node,
      address: call.address,
      providerId: call.providerId,
      wireId: call.wireId,
      messageId: call.messageId,
      context: request,
      composition: compose(resolved),
      systemParts: sent,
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

  const announce = async (pending: unknown, resolved: ModelInput): Promise<void> => {
    if (pending instanceof AiCall) {
      pending.onStarted(call => started(call, resolved));
      pending.onRetry(retrying);
    } else {
      announced.requestedAt = Date.now();
      await emitEvent(step, AiModelRequestedEvent, {
        step: pass,
        purpose,
        node,
        address: request.settings.modelId,
        context: request,
        composition: compose(resolved),
        systemParts: sent,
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
      current.set("agent_kit.tokens.cache_read", made.usage.cacheReadTokens);
      current.set("agent_kit.tokens.cache_write", made.usage.cacheWriteTokens);
      current.set("agent_kit.tokens.reasoning", made.usage.reasoningTokens);
      current.set("agent_kit.first_token_ms", announced.firstTokenMs);
      current.set("agent_kit.slot_wait_ms", announced.slotWaitMs);
    }
    return made;
  });

  if (isAiCallError(result)) {
    if (result.kind !== AiCallErrorKind.Canceled && !(retryWithout !== null && retryWithout(result))) {
      await emitEvent(step, AiModelFailedEvent, { step: pass, purpose, node, error: result, shape: requestShape(request) });
    }
    return result;
  }
  await emitEvent(step, AiModelGeneratedEvent, {
    step: pass,
    purpose,
    node,
    generation: result,
    address: request.settings.modelId,
    firstTokenMs: announced.firstTokenMs,
    slotWaitMs: announced.slotWaitMs,
  });
  return result;
}

async function delta(step: AiGraphStep, announced: Announced, kind: string, index: number, text: string): Promise<void> {
  const piece = kind === "reasoning" ? AiReasoningDeltaSchema.parse({ index, text }) : AiTextDeltaSchema.parse({ index, text });
  await step.emit.emit(AiModelDeltaEvent, { messageId: announced.messageId, delta: piece }, { validated: true });
}

async function chatRequestOf(step: AiGraphStep, input: ModelInput): Promise<{ chat: ChatRequest; resolved: ModelInput } | AiCallError> {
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
  const resolved = { ...input, messages };
  const built = toChatRequest(resolved);
  if (!built.ok) {
    return aiCallError({
      kind: AiCallErrorKind.Request,
      code: AiErrorCode.InvalidContext,
      message: `${built.error.field}: ${built.error.message}`,
      retryable: false,
    });
  }
  return { chat: built.value, resolved };
}

async function makeCall(
  step: AiGraphStep,
  input: ModelInput,
  announce: (pending: unknown, resolved: ModelInput) => Promise<void>,
  announced: Announced,
): Promise<AiTurn | AiCallError> {
  let slot: AiSlot | null = null;
  try {
    const prepared = await chatRequestOf(step, input);
    if (isAiCallError(prepared)) return prepared;
    const request = prepared.chat;
    const waiting = new AbortController();
    void step.cancellation.wait().then(() => waiting.abort());
    const admission = modelAdmission(input.settings.modelId);
    slot = await (admission?.acquire(waiting.signal) ?? modelStreamSlots.acquire(maxModelStreams(), waiting.signal));
    if (slot === null) {
      return aiCallError({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, message: step.cancellation.requested ?? "canceled", retryable: false });
    }
    announced.slotWaitMs = Math.max(0, Math.round(slot.waitedMs));
    logStreamWait(slot.waitedMs, modelStreamSlots.running, modelStreamSlots.waiting);
    const options = { caller: aiMessagesAnswering(input.messages) };
    const observe = (pending: unknown) => {
      if (admission && pending instanceof AiCall) pending.onRetry(notice => admission.throttle(notice.error, notice.delay));
      return announce(pending, prepared.resolved);
    };
    let result: AiTurn | AiCallError;
    if (step.stream) {
      const streamed = step.generator.stream(request, options);
      await observe(streamed);
      result = await drain(streamed, step, announced);
    } else {
      const awaited = step.generator.generate(request, options);
      await observe(awaited);
      result = await awaited;
    }
    if (isAiCallError(result)) admission?.throttle(result);
    return result;
  } finally {
    slot?.release();
    step.cancellation.released();
  }
}

async function drain(
  pending: AsyncIterable<AiStreamEvent>,
  step: AiGraphStep,
  announced: Announced,
): Promise<AiTurn | AiCallError> {
  let terminal: AiTurn | AiCallError | null = null;
  const splitter = step.thinkingTags ? new ThinkingSplitter() : null;
  const events = pending[Symbol.asyncIterator]();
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
      if (announced.firstTokenMs === null && !isAiCallError(event)) {
        const base = announced.requestedAt;
        if (base !== null) {
          announced.firstTokenMs = Math.max(0, Date.now() - base);
        }
      }
      if (isAiTurn(event) || isAiCallError(event)) {
        terminal = event;
      } else if (splitter !== null && event.kind === "text") {
        await addSplit(splitter.feed(event.text), event.index);
      } else if (splitter === null && DeltaBatcher.joins(event)) {
        await batcher.add(event.kind, event.index, event.text);
      } else {
        if (splitter !== null) {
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
