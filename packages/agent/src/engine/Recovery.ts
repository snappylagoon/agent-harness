/**
 * Recovery (`generation.recovery`): a call that stopped on a cap, made again with what it ran out of.
 *
 * Two failures are the call's cap, not the model failing, and asking again unchanged would hit the cap the same way, so
 * each retry changes what ran out:
 *
 * - **`output_truncated`**: a tool call cut off by `maxOutputTokens` (reasoning counts against it). Under `escalate` the
 *   call is made once more with the cap straight at the ceiling (`maxOutputTokensCeiling`, or the model card's output
 *   maximum, never above it), or one reasoning effort lower when the cap is already there. A retry that fails for any
 *   reason, or `tell_model`, answers the cut-off call with an error the model reads (send a smaller input, or split the
 *   work) and the loop goes on, as `approvals.on_deny: tell_model` does. A call cut off again on the pass right after the
 *   model was told fails the turn with `output_truncated`.
 * - **`context_window_exceeded`** (and `context_overflow`, a request refused as too long before it starts): under `shrink`
 *   the call is made once more with the largest tool results cut down to a head and a tail and a marker saying how much
 *   was cut, in what is sent only: the transcript keeps them whole. Truncation only, never a summarising call: it is
 *   deterministic and cannot itself fail. A retry that still fails fails the turn with its own error.
 *
 * Recovery only ever adds a way forward. Every step that cannot be taken (no ceiling known, nothing to cut, a model card
 * that cannot be read) degrades to the next, and what it records (`model.retrying`, logs) never throws into the turn. The
 * partial message of a failed call is never appended. Each retry is a model call: its usage is the step's, counted against
 * the turn's budget like any other, and the failed call's is not, because an error reports no usage and spend is never
 * guessed.
 */

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { type AiCallError, isAiCallError, type AiTurn, AiMessageSchema, AiRole, aiIsDisplayOnlyPart, type AiMessage } from "@agent-harness/core";
import { isAiTurn, log } from "@agent-harness/core/generation/index";
import { AiReasoningEffort } from "@agent-harness/core/generation/Settings";
import type { AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import type { AiToolResult } from "@agent-harness/core/Messages";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import { AiToolErrorKind, AiToolErrorSchema } from "../tools/Contract";
import { ModelInputSchema } from "../records/ModelInput";
import type { ModelInput } from "../records/ModelInput";
import { AiModelFailedEvent, AiModelPurpose, AiModelRetryingEvent } from "../events/Kinds";
import type { AiResolvedRecoverySettings } from "../records/AgentConfig";
import { aiAgentContextCalls } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { AiToolErroredSchema, stepMessage } from "../records/Messages";
import { callModel } from "./ModelCall";
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";

export const TRUNCATED = "output_truncated";
export const CONTEXT_WINDOW = "context_window_exceeded";
/** A request too long to start: the same cure as a window that filled up. */
export const OVERFLOW = "context_overflow";
const E = AiReasoningEffort;
// lowest first
const EFFORTS: readonly AiReasoningEffort[] = [E.Off, E.Low, E.Medium, E.High, E.XHigh, E.Max];
/** The estimate `aiAgentContextEstimatedTokens` uses. */
export const CHARS_PER_TOKEN = 4;
// how much of the window a shrunk request aims at, since characters only estimate tokens
const FILL = 0.8;
/** The least of a tool result that is ever kept: its head and its tail. */
export const KEEP_CHARS = 2_000;

/** Whether `generate` recovers from `error` under `recovery`, so its failure is not announced yet. */
export function recoverable(error: AiCallError, recovery: AiResolvedRecoverySettings): boolean {
  if (error.code === TRUNCATED) {
    return recovery.outputTruncated !== "fail";
  }
  if (error.code === CONTEXT_WINDOW || error.code === OVERFLOW) {
    return recovery.contextWindow === "shrink";
  }
  return false;
}

/**
 * What recovery came to: the answer and the request that got it, the messages that tell the model its call was cut off
 * (`answered`, appended in place of an answer), or the error that ends the turn, already announced.
 */
export type AiRecovered = {
  readonly result: AiTurn | AiCallError;
  readonly request: ModelInput;
  readonly answered: readonly AiMessage[];
};

function recoveredAs(result: AiTurn | AiCallError, request: ModelInput, answered: readonly AiMessage[] = []): AiRecovered {
  return { result, request, answered };
}

/**
 * Recover from `error`, which `recoverable` accepted: at most one more call for a full context window, then at most one
 * for a cut-off tool call.
 */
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
    // the shrunk call was cut off by the output cap: recovered as any other
    error = retried;
    current = sent;
  }
  // the cut-off call the model is told about, and the request it was cut under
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

// ── a cut-off tool call ───────────────────────────────────────────────────────

type Escalation = {
  readonly request: ModelInput;
  /** What `model.retrying` says changed: `maxOutputTokens` or `reasoning`. */
  readonly changed: Record<string, unknown>;
};

/**
 * The request with the cap at the ceiling, or one effort lower when it is already there; none when neither can change (no
 * ceiling known, reasoning off or the model's default).
 */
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

/**
 * The next effort below `effort` that the model honours; none when reasoning is off, left to the model's default (which is
 * not guessed), or already at the lowest.
 */
function lowerEffort(effort: AiReasoningEffort | undefined, capabilities: AiModelCapabilities | null): AiReasoningEffort | null {
  if (effort === undefined || effort === E.Off || capabilities === null) {
    return null;
  }
  const honoured = capabilities.input.reasoning.supportedEfforts;
  const below = EFFORTS.slice(0, EFFORTS.indexOf(effort));
  return [...below].reverse().find((candidate) => honoured.has(candidate)) ?? null;
}

/** The cut-off call's id and name, which the stream assembler puts on `partial`; none when the error has none. */
function cutOffOf(error: AiCallError): readonly [string, string] | null {
  const uses = error.partial !== null ? error.partial.content.filter((part) => part.kind === "tool_use") : [];
  const first = uses[0];
  return first !== undefined && first.kind === "tool_use" ? [first.toolUseId, first.name] : null;
}

/** The latest batch is a cut-off call the model was told about: the pass right after it. */
function told(context: AiAgentContext): boolean {
  return aiAgentContextCalls(context).some((call) => call.error !== null && call.error.code === TRUNCATED);
}

/**
 * The cut-off call, as the assistant made it (its id and name, no input), and the error that answers it. `run tools`
 * writes the error result the model reads, as for any call that ended before it ran.
 */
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

// ── a full context window ─────────────────────────────────────────────────────

/**
 * The call made again with the largest tool results cut, and the request it was made with; `error` and `request`
 * unchanged when there is nothing to cut.
 */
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
    shrunken = shrink(request, window);
  } catch (failure) {
    // bookkeeping never throws into the turn: nothing is cut, and the error stands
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

/**
 * `request` with its largest tool results cut to a head and a tail, and the characters cut by `toolUseId`; none when
 * there is nothing to cut. With the window known, they are cut until the request is estimated to fill `FILL` of what the
 * window leaves beside the answer; without it, or when the estimate says it already fits, half of the tool results'
 * characters go. Every result keeps at least `KEEP_CHARS`.
 */
export function shrink(request: ModelInput, window: number | null): readonly [ModelInput, Record<string, number>] | null {
  const sizes = new Map<string, number>();
  for (const message of request.messages) {
    if (message.role === AiRole.TOOL) {
      for (const part of message.content) {
        if (part.kind === "tool_result") {
          sizes.set(part.toolUseId, part.output.length);
        }
      }
    }
  }
  if (sizes.size === 0) {
    return null;
  }
  const sizeList = [...sizes.values()];
  const toolChars = sizeList.reduce((a, b) => a + b, 0);
  let total = toolChars + request.messages.reduce((sum, message) => sum + messageText(message).length, 0);
  total += request.system !== null ? messageText(request.system).length : 0;
  let room: number | null = null;
  if (window !== null) {
    const reserve = request.settings.kind === "text" ? request.settings.maxOutputTokens : 0;
    room = Math.trunc(Math.max(window - reserve, 0) * CHARS_PER_TOKEN * FILL);
  }
  const need = room !== null && total > room ? total - room : Math.floor(toolChars / 2);
  const cap = Math.max(level([...sizeList].sort((a, b) => b - a), need), KEEP_CHARS);
  const cut: Record<string, number> = {};
  const messages: AiMessage[] = [];
  for (const message of request.messages) {
    if (message.role !== AiRole.TOOL) {
      messages.push(message);
      continue;
    }
    const content = message.content.map((part) => {
      if (part.kind === "tool_result" && part.output.length > cap) {
        cut[part.toolUseId] = part.output.length - cap;
        const shortened: AiToolResult = { ...part, output: cutText(part.output, cap) };
        return shortened;
      }
      return part;
    });
    messages.push(AiMessageSchema.parse({ ...message, content }));
  }
  if (Object.keys(cut).length === 0) {
    return null;
  }
  return [ModelInputSchema.parse({ ...request, messages }), cut];
}

/** The text parts of a message, joined: what its characters count as. */
function messageText(message: AiMessage): string {
  return message.content
    .filter((part) => part.kind === "text" && !aiIsDisplayOnlyPart(part))
    .map((part) => (part.kind === "text" ? part.text : ""))
    .join("\n");
}

/**
 * The largest cap that removes at least `need` characters when every size above it is cut to it (sizes largest first);
 * zero when not even cutting all of them would.
 */
function level(sizes: readonly number[], need: number): number {
  for (let k = 1; k <= sizes.length; k += 1) {
    const cap = Math.floor((sizes.slice(0, k).reduce((a, b) => a + b, 0) - need) / k);
    if (k === sizes.length || cap >= (sizes[k] as number)) {
      return Math.max(cap, 0);
    }
  }
  return 0;
}

function cutText(output: string, cap: number): string {
  const head = output.slice(0, Math.floor(cap / 2));
  const tail = output.slice(output.length - (cap - Math.floor(cap / 2)));
  const gone = output.length - cap;
  return `${head}\n\n[... ${gone} of ${output.length} characters cut here to fit the model's context window ...]\n\n${tail}`;
}

// ── shared ────────────────────────────────────────────────────────────────────

/** A retry's failure is recovery's to report: degraded to the next step, or announced by `failed`. */
function any(): boolean {
  return true;
}

/** The model's card as its provider serves it; none when it cannot be read, which recovery takes as unknown. */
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

/** Recovery has no way forward left: the turn fails with the true cause, announced as `model.failed`. */
async function failed(
  step: AiGraphStep,
  request: ModelInput,
  error: AiCallError,
  pass: number,
  node: string,
): Promise<AiRecovered> {
  await emitEvent(step, AiModelFailedEvent, { step: pass, purpose: AiModelPurpose.Turn, node, error });
  return recoveredAs(error, request);
}
