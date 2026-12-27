
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { type AiCallError, isAiCallError, type AiTurn, AiMessageSchema, AiRole, type AiMessage } from "@agent-harness/core";
import { isAiTurn, log } from "@agent-harness/core/generation/index";
import { AiReasoningEffort } from "@agent-harness/core/generation/Settings";
import type { AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import { AiToolErrorKind, AiToolErrorSchema } from "../tools/Contract";
import { ModelInputSchema } from "../records/ModelInput";
import type { ModelInput } from "../records/ModelInput";
import { AiModelFailedEvent, AiModelPurpose, AiModelRetryingEvent } from "../events/Kinds";
import type { AiResolvedRecoverySettings } from "../records/AgentConfig";
import { aiAgentContextCalls } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { AiToolErroredSchema, stepMessage } from "../records/Messages";
import { messageInputTokens, toolDefinitionTokens } from "@agent-harness/core/Tokens";
import { FILL, KEEP_CHARS, shrinkToolResults } from "./Shrink";
import { requestShape } from "../records/RequestShape";
import { callModel } from "./ModelCall";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";

export const TRUNCATED = "output_truncated";
export const CONTEXT_WINDOW = "context_window_exceeded";
export const OVERFLOW = "context_overflow";
const E = AiReasoningEffort;
const EFFORTS: readonly AiReasoningEffort[] = [E.Off, E.Low, E.Medium, E.High, E.XHigh, E.Max];
export { KEEP_CHARS };

/** The reason on `model.retrying` when a request was sent again without the reasoning blocks of its history. */
export const REASONING_REPLAY_REFUSED = "reasoning_replay_refused";
// Turns whose provider refused a replayed reasoning block: the rest of that turn does not send the blocks again. The graph copies the
// step at each edge, so the turn is told apart by `step.deferred`, the one array every copy of the turn's step shares.
const replayRefused = new WeakSet<object>();

/** A history that carries signed or redacted reasoning blocks (the ones a provider checks when they are sent back). */
export function replaysReasoning(request: ModelInput): boolean {
  return request.messages.some((message) => message.content.some((part) => part.kind === "reasoning"));
}

/**
 * The provider refused the request itself (a 400, never retryable as it is) and the request sends reasoning blocks back: a block it will
 * not accept (for example a signature that no longer matches its text) is the one cause that can be removed without losing the answer.
 */
export function refusedReasoningReplay(error: AiCallError, request: ModelInput): boolean {
  const refused = error.kind === AiCallErrorKind.Request && !error.retryable && (error.status === 400 || error.errorType === "invalid_request");
  return refused && error.code !== TRUNCATED && error.code !== CONTEXT_WINDOW && error.code !== OVERFLOW && replaysReasoning(request);
}

/**
 * The same request with no reasoning block in its history, or null when no message is left. A model that can think with reasoning off is
 * asked not to think, since a model that thinks on a budget wants its blocks back. A model that always thinks (it decides by itself per
 * step) keeps its reasoning setting: a history with no blocks is valid for it. Messages that held only reasoning are dropped.
 */
export function withoutReasoning(request: ModelInput, capabilities: AiModelCapabilities | null): ModelInput | null {
  const settings = request.settings;
  const thinks = settings.kind === "text" && settings.reasoning !== undefined && settings.reasoning !== E.Off;
  const canStopThinking = capabilities !== null && capabilities.input.reasoning.supportedEfforts.has(E.Off);
  const messages = request.messages
    .map((message) => ({ ...message, content: message.content.filter((part) => part.kind !== "reasoning") }))
    .filter((message) => message.content.length > 0);
  if (messages.length === 0) {
    return null;
  }
  const quiet: AiResolvedTextSettings | typeof settings =
    settings.kind === "text" && thinks && canStopThinking ? { ...settings, reasoning: E.Off, reasoningBudgetTokens: undefined } : settings;
  try {
    return ModelInputSchema.parse({ ...request, messages, settings: quiet });
  } catch (failure) {
    log.exception(`could not rebuild the request to ${settings.modelId} without its reasoning blocks`, failure);
    return null;
  }
}

/** The origin Anthropic's signed reasoning blocks carry (`REASONING_FORMATS` in core). */
const SIGNED_ORIGIN = "anthropic";

/**
 * A model that always thinks decides by itself, step by step, and takes a history of message contents only. Anthropic's signed blocks are
 * tied to the exact request that made them (system text, tool set, earlier messages): a tool the turn loads on the way makes every block
 * stale and the provider refuses the whole request. So they are not sent back to such a model. A model that can stop thinking keeps its
 * blocks (one that thinks on a budget wants them back), and so do blocks of another origin (a Gemini thought signature is required).
 */
export async function withoutSignedReasoning(step: AiGraphStep, request: ModelInput): Promise<ModelInput> {
  const signed = (part: { readonly kind: string; readonly origin?: string | null }): boolean => part.kind === "reasoning" && part.origin === SIGNED_ORIGIN;
  if (!request.messages.some((message) => message.content.some(signed))) {
    return request;
  }
  const capabilities = await capabilitiesOf(step, request.settings.modelId);
  if (capabilities === null || !capabilities.input.reasoning.mandatory) {
    return request;
  }
  const messages = request.messages
    .map((message) => ({ ...message, content: message.content.filter((part) => !signed(part)) }))
    .filter((message) => message.content.length > 0);
  if (messages.length === 0) {
    return request;
  }
  try {
    return ModelInputSchema.parse({ ...request, messages });
  } catch (failure) {
    log.exception(`could not rebuild the request to ${request.settings.modelId} without its signed reasoning blocks`, failure);
    return request;
  }
}

/** Once a turn has had its reasoning blocks refused, its next requests leave them out from the start. */
export async function withoutRefusedReasoning(step: AiGraphStep, request: ModelInput): Promise<ModelInput> {
  if (!replayRefused.has(step.deferred) || !replaysReasoning(request)) {
    return request;
  }
  return withoutReasoning(request, await capabilitiesOf(step, request.settings.modelId)) ?? request;
}

/** Sends a refused request again without the reasoning blocks of its history. Ends the call as failed when that cannot be done. */
export async function recoveredWithoutReasoning(
  step: AiGraphStep,
  request: ModelInput,
  error: AiCallError,
  pass: number,
  node: string,
): Promise<AiRecovered> {
  const retry = withoutReasoning(request, await capabilitiesOf(step, request.settings.modelId));
  if (retry === null) {
    return failed(step, request, error, pass, node);
  }
  const dropped = requestShape(request).blocks["reasoning"] ?? 0;
  const retried = { reasoning: retry.settings.kind === "text" ? (retry.settings.reasoning ?? null) : null };
  console.warn(
    `${request.settings.modelId} refused the request (${error.code}: ${error.message}); sending it again without ${dropped} replayed reasoning blocks` +
      (retried.reasoning === null || retried.reasoning === E.Off ? " and with reasoning off" : " and with its reasoning setting kept"),
  );
  await emitEvent(step, AiModelRetryingEvent, {
    step: pass,
    purpose: AiModelPurpose.Turn,
    node,
    attempt: 1,
    delayS: 0,
    error,
    reason: REASONING_REPLAY_REFUSED,
    reasoning: retried.reasoning,
    shape: requestShape(request),
  });
  const result = await callModel(step, retry, { pass, purpose: AiModelPurpose.Turn, node, retryWithout: null });
  if (isAiTurn(result)) {
    replayRefused.add(step.deferred);
  }
  return recoveredAs(result, retry);
}

export function recoverable(error: AiCallError, recovery: AiResolvedRecoverySettings): boolean {
  if (error.code === TRUNCATED) {
    return recovery.outputTruncated !== "fail";
  }
  if (error.code === CONTEXT_WINDOW || error.code === OVERFLOW) {
    return recovery.contextWindow === "shrink";
  }
  return false;
}

export type AiRecovered = {
  readonly result: AiTurn | AiCallError;
  readonly request: ModelInput;
  readonly answered: readonly AiMessage[];
};

function recoveredAs(result: AiTurn | AiCallError, request: ModelInput, answered: readonly AiMessage[] = []): AiRecovered {
  return { result, request, answered };
}

export async function recovered(
  step: AiGraphStep,
  context: AiAgentContext,
  request: ModelInput,
  initial: AiCallError,
  options: { pass: number; node: string },
): Promise<AiRecovered> {
  const { pass, node } = options;
  let error = initial;
  let current = request;
  if (error.code === CONTEXT_WINDOW || error.code === OVERFLOW) {
    const [retried, sent] = await shrunkRetry(step, current, error, pass, node);
    if (isAiTurn(retried) || retried.kind === AiCallErrorKind.Canceled) {
      return recoveredAs(retried, sent);
    }
    if (!recoverable(retried, step.recovery) || retried.code !== TRUNCATED) {
      return failed(step, sent, retried, pass, node);
    }
    error = retried;
    current = sent;
  }
  let cutOff = error;
  let cutRequest = current;
  if (step.recovery.outputTruncated === "escalate") {
    const escalation = await escalated(step, current);
    if (escalation !== null) {
      await announce(step, error, pass, node, escalation.changed);
      const result = await callModel(step, escalation.request, {
        pass,
        purpose: AiModelPurpose.Turn,
        node,
        retryWithout: any,
      });
      if (isAiTurn(result)) {
        return recoveredAs(result, escalation.request);
      }
      if (result.kind === AiCallErrorKind.Canceled) {
        return recoveredAs(result, current);
      }
      console.warn(
        `recovery retry failed on ${current.settings.modelId}: code=${result.code}: ${result.message}`,
      );
      if (result.code === TRUNCATED && cutOffOf(result) !== null) {
        cutOff = result;
        cutRequest = escalation.request;
      }
    }
  }
  if (told(context) || cutOffOf(cutOff) === null) {
    return failed(step, current, cutOff, pass, node);
  }
  return recoveredAs(cutOff, current, answeredBy(step, cutOff, cutRequest));
}


type Escalation = {
  readonly request: ModelInput;
  readonly changed: Record<string, unknown>;
};

async function escalated(step: AiGraphStep, request: ModelInput): Promise<Escalation | null> {
  const settings = request.settings;
  if (settings.kind !== "text") {
    return null;
  }
  const capabilities = await capabilitiesOf(step, settings.modelId);
  const card = capabilities !== null ? capabilities.output.maxTokens : undefined;
  const ceilings = [step.recovery.maxOutputTokensCeiling, card].filter((n): n is number => n !== null && n !== undefined);
  const ceiling = ceilings.length > 0 ? Math.min(...ceilings) : null;
  if (ceiling !== null && ceiling > settings.maxOutputTokens) {
    const raised: AiResolvedTextSettings = { ...settings, maxOutputTokens: ceiling };
    return { request: withSettings(request, raised), changed: { maxOutputTokens: ceiling } };
  }
  const lower = lowerEffort(settings.reasoning, capabilities);
  if (lower === null) {
    return null;
  }
  const lowered: AiResolvedTextSettings = { ...settings, reasoning: lower, reasoningBudgetTokens: undefined };
  return { request: withSettings(request, lowered), changed: { reasoning: lower } };
}

function withSettings(request: ModelInput, settings: AiResolvedTextSettings): ModelInput {
  return ModelInputSchema.parse({ ...request, settings });
}

function lowerEffort(effort: AiReasoningEffort | undefined, capabilities: AiModelCapabilities | null): AiReasoningEffort | null {
  if (effort === undefined || effort === E.Off || capabilities === null) {
    return null;
  }
  const honoured = capabilities.input.reasoning.supportedEfforts;
  const below = EFFORTS.slice(0, EFFORTS.indexOf(effort));
  return [...below].reverse().find((candidate) => honoured.has(candidate)) ?? null;
}

function cutOffOf(error: AiCallError): readonly [string, string] | null {
  const uses = error.partial !== null ? error.partial.content.filter((part) => part.kind === "tool_use") : [];
  const first = uses[0];
  return first !== undefined && first.kind === "tool_use" ? [first.toolUseId, first.name] : null;
}

function told(context: AiAgentContext): boolean {
  return aiAgentContextCalls(context).some((call) => call.error !== null && call.error.code === TRUNCATED);
}

function answeredBy(step: AiGraphStep, error: AiCallError, request: ModelInput): AiMessage[] {
  const cut = cutOffOf(error);
  if (cut === null || error.partial === null) {
    throw new Error("recovered checked that the call was cut off");
  }
  const [toolUseId, name] = cut;
  const cap = request.settings.kind === "text" ? request.settings.maxOutputTokens : null;
  const at = cap !== null ? ` at the output cap of ${cap} tokens` : "";
  const toldError = AiToolErrorSchema.parse({
    kind: AiToolErrorKind.Target,
    code: TRUNCATED,
    message: `your call to ${name} was cut off${at} before its input was complete, so it was not run: send a smaller input, or split the work into several calls`,
    retryable: false,
  });
  const call = AiMessageSchema.parse({
    id: step.ids(),
    role: AiRole.ASSISTANT,
    content: error.partial.content.filter((part) => part.kind === "tool_use").slice(0, 1),
  });
  console.warn(`tool_use ${JSON.stringify(toolUseId)} (${name}) cut off by the output cap again: the model is told`);
  return [call, stepMessage([AiToolErroredSchema.parse({ toolUseId, error: toldError })])];
}


async function shrunkRetry(
  step: AiGraphStep,
  request: ModelInput,
  error: AiCallError,
  pass: number,
  node: string,
): Promise<readonly [AiTurn | AiCallError, ModelInput]> {
  let window: number | null = null;
  const capabilities = await capabilitiesOf(step, request.settings.modelId);
  if (capabilities !== null) {
    window = capabilities.input.maxTokens;
  }
  let shrunken: readonly [ModelInput, Record<string, number>] | null;
  try {
    shrunken = shrink(request, window, capabilities?.input.maxPromptTokens);
  } catch (failure) {
    log.exception(`could not shrink the request to ${request.settings.modelId}`, failure);
    shrunken = null;
  }
  if (shrunken === null) {
    return [error, request];
  }
  const [smaller, cut] = shrunken;
  console.warn(
    `context window of ${request.settings.modelId} exceeded (window=${window}): retrying with ${Object.keys(cut).length} tool results cut by ${Object.values(cut).reduce((a, b) => a + b, 0)} characters`,
  );
  await announce(step, error, pass, node, { shrunk: cut });
  const retried = await callModel(step, smaller, { pass, purpose: AiModelPurpose.Turn, node, retryWithout: any });
  return [retried, smaller];
}

export function shrink(request: ModelInput, window: number | null, promptLimit?: number | null): readonly [ModelInput, Record<string, number>] | null {
  const reserve = request.settings.kind === "text" ? request.settings.maxOutputTokens : 0;
  const limit = Math.min(window === null ? Infinity : Math.max(window - reserve, 0), promptLimit ?? Infinity);
  const room = Number.isFinite(limit) ? Math.floor(limit * FILL) : null;
  const extraTokens = (request.system ? messageInputTokens(request.system) : 0) + toolDefinitionTokens(request.tools);
  const shrunk = shrinkToolResults(request.messages, { extraTokens, room });
  if (shrunk === null) {
    return null;
  }
  return [ModelInputSchema.parse({ ...request, messages: shrunk[0] }), shrunk[1]];
}

function any(): boolean {
  return true;
}

async function capabilitiesOf(step: AiGraphStep, modelId: string): Promise<AiModelCapabilities | null> {
  try {
    const found = await step.generator.capabilities(modelId);
    return isAiCallError(found) ? null : found;
  } catch (failure) {
    log.exception(`could not read the model card of ${modelId} for recovery`, failure);
    return null;
  }
}

async function announce(
  step: AiGraphStep,
  error: AiCallError,
  pass: number,
  node: string,
  changed: Record<string, unknown>,
): Promise<void> {
  await emitEvent(step, AiModelRetryingEvent, {
    step: pass,
    purpose: AiModelPurpose.Turn,
    node,
    attempt: 1,
    delayS: 0,
    error,
    reason: error.code === OVERFLOW ? CONTEXT_WINDOW : error.code,
    ...changed,
  });
}

async function failed(
  step: AiGraphStep,
  request: ModelInput,
  error: AiCallError,
  pass: number,
  node: string,
): Promise<AiRecovered> {
  await emitEvent(step, AiModelFailedEvent, { step: pass, purpose: AiModelPurpose.Turn, node, error, shape: requestShape(request) });
  return recoveredAs(error, request);
}
