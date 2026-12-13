/**
 * The unsupported-parameter policy, one function over the declared capabilities.
 *
 * OpenRouter's `require_parameters` is a routing rule; a converter has one endpoint, so it becomes a per-field disposition:
 * PASS (native), EMULATE (a faithful rewrite, recorded), DROP (a hint with no equivalent, recorded) or REFUSE (before any
 * network call). `provider.require_parameters` turns every DROP into a REFUSE; the always-refuse list is refused either
 * way, because dropping those fields would return a wrong-shaped answer.
 */

import { ChatPartType, StructuredOutputs, fail, ok, emptyReport } from "./Converter";
import type { ChatRequest, ConversionRefusal, ConversionReport, ConverterCapabilities, Result } from "./Converter";

export const Disposition = { Pass: "pass", Emulate: "emulate", Drop: "drop", Refuse: "refuse" } as const;
export type Disposition = (typeof Disposition)[keyof typeof Disposition];

/** The OpenRouter `Parameter` names this policy classifies, spelled once. */
export const Param = {
  Temperature: "temperature",
  TopP: "top_p",
  TopK: "top_k",
  MinP: "min_p",
  TopA: "top_a",
  FrequencyPenalty: "frequency_penalty",
  PresencePenalty: "presence_penalty",
  RepetitionPenalty: "repetition_penalty",
  MaxTokens: "max_tokens",
  MaxCompletionTokens: "max_completion_tokens",
  LogitBias: "logit_bias",
  Logprobs: "logprobs",
  TopLogprobs: "top_logprobs",
  Seed: "seed",
  ResponseFormat: "response_format",
  StructuredOutputs: "structured_outputs",
  Stop: "stop",
  Tools: "tools",
  ToolChoice: "tool_choice",
  ParallelToolCalls: "parallel_tool_calls",
  Reasoning: "reasoning",
  ReasoningEffort: "reasoning_effort",
} as const;
export type Param = (typeof Param)[keyof typeof Param];

/** The request fields that are plain sampling or output hints: when set and unsupported they are dropped (or refused under `require_parameters`). */
const HINT_FIELDS: readonly Param[] = [
  Param.Temperature,
  Param.TopP,
  Param.TopK,
  Param.MinP,
  Param.TopA,
  Param.FrequencyPenalty,
  Param.PresencePenalty,
  Param.RepetitionPenalty,
  Param.MaxTokens,
  Param.MaxCompletionTokens,
  Param.LogitBias,
  Param.TopLogprobs,
  Param.Seed,
  Param.Stop,
  Param.ParallelToolCalls,
];

/** The `response_format` types that can never be honoured by a converter. */
const REFUSED_FORMATS: ReadonlySet<string> = new Set(["grammar", "python"]);

const JSON_SCHEMA_FORMAT = "json_schema";
const TEXT_FORMAT = "text";
const TOOL_CHOICE_NONE = "none";
const TOOL_CHOICE_AUTO = "auto";
const EFFORT_NONE = "none";

export type FieldDecision = {
  readonly field: string;
  readonly disposition: Disposition;
  readonly reason: string;
};

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function requestedEffort(req: ChatRequest): string | undefined {
  const effort = req.reasoning?.effort ?? req.reasoning_effort;
  return typeof effort === "string" ? effort : undefined;
}

function forcedToolChoice(req: ChatRequest): boolean {
  const choice = req.tool_choice;
  return isSet(choice) && choice !== TOOL_CHOICE_NONE && choice !== TOOL_CHOICE_AUTO;
}

function responseFormatType(req: ChatRequest): string | undefined {
  const type = (req.response_format as { type?: unknown } | undefined)?.type;
  return typeof type === "string" ? type : undefined;
}

/** The request fields that are set, as the `Parameter` names a model's `supported_parameters` lists. */
export function requestedParameters(req: ChatRequest): Param[] {
  const found: Param[] = HINT_FIELDS.filter((field) => isSet((req as Record<string, unknown>)[field]) && !(field === Param.Stop && Array.isArray(req.stop) && req.stop.length === 0));
  if (req.logprobs === true) {
    found.push(Param.Logprobs);
  }
  if ((req.tools?.length ?? 0) > 0) {
    found.push(Param.Tools);
  }
  if (isSet(req.tool_choice)) {
    found.push(Param.ToolChoice);
  }
  const format = responseFormatType(req);
  if (format !== undefined && format !== TEXT_FORMAT) {
    found.push(Param.ResponseFormat);
    if (format === JSON_SCHEMA_FORMAT) {
      found.push(Param.StructuredOutputs);
    }
  }
  const effort = requestedEffort(req);
  if (isSet(req.reasoning) && (effort !== EFFORT_NONE || req.reasoning?.enabled === true)) {
    found.push(Param.Reasoning);
  }
  if (effort !== undefined && effort !== EFFORT_NONE && isSet(req.reasoning_effort)) {
    found.push(Param.ReasoningEffort);
  }
  return found;
}

/** The set parameters the model does not list: the one function the router (candidate filter) and a converter (per request) both use. */
export function unsupportedOf(req: ChatRequest, caps: ConverterCapabilities): Param[] {
  return requestedParameters(req).filter((field) => !caps.supportedParameters.has(field));
}

/** The first always-refuse condition the request meets, or `null`: these are refused whatever `require_parameters` says. */
export function alwaysRefused(req: ChatRequest, caps: ConverterCapabilities): ConversionRefusal | null {
  const supports = (field: Param): boolean => caps.supportedParameters.has(field);
  const detail = caps.detail;

  const readable = detail.inputParts ?? new Set<ChatPartType>([ChatPartType.Text]);
  for (const [i, message] of req.messages.entries()) {
    const content = "content" in message ? message.content : undefined;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const [j, part] of content.entries()) {
      if (part.type !== ChatPartType.Text && !readable.has(part.type as ChatPartType)) {
        return { field: `messages[${i}].content[${j}]`, message: `a ${part.type} part cannot be read by this model` };
      }
    }
  }

  if (forcedToolChoice(req)) {
    const hasTools = (req.tools?.length ?? 0) > 0;
    if (!hasTools || !supports(Param.Tools)) {
      return { field: Param.ToolChoice, message: "a forced tool call needs tools this model can call" };
    }
    const choices = detail.toolChoice;
    const named = typeof req.tool_choice === "object";
    if (choices !== undefined && !choices.has(named ? "named" : "required")) {
      return { field: Param.ToolChoice, message: "this model cannot be forced to call a tool" };
    }
  }

  const format = responseFormatType(req);
  if (format !== undefined && REFUSED_FORMATS.has(format)) {
    return { field: Param.ResponseFormat, message: `response_format ${format} is not supported` };
  }
  if (format === JSON_SCHEMA_FORMAT) {
    const strict = (req.response_format as { json_schema?: { strict?: unknown } }).json_schema?.strict === true;
    const mode = detail.structuredOutputs ?? StructuredOutputs.None;
    if (strict && (mode === StructuredOutputs.None || mode === StructuredOutputs.Prompt)) {
      return { field: Param.ResponseFormat, message: "a strict json_schema cannot be enforced by this model" };
    }
  }

  if (req.logprobs === true && !supports(Param.Logprobs)) {
    return { field: Param.Logprobs, message: "logprobs are not available for this model" };
  }

  const effort = requestedEffort(req);
  if (effort !== undefined && effort !== EFFORT_NONE) {
    const reasoning = detail.reasoning;
    const honoured = supports(Param.Reasoning) && reasoning !== undefined && (reasoning.efforts === undefined || reasoning.efforts.has(effort));
    if (!honoured) {
      return { field: Param.Reasoning, message: `reasoning effort ${effort} cannot be honoured by this model` };
    }
  }
  return null;
}

/** The disposition of one set parameter the model does not list (or lists), under `requireParameters`. */
export function dispositionOf(
  field: Param,
  req: ChatRequest,
  caps: ConverterCapabilities,
  policy: { readonly requireParameters: boolean },
): FieldDecision {
  if (caps.supportedParameters.has(field)) {
    return { field, disposition: Disposition.Pass, reason: "supported" };
  }
  const mode = caps.detail.structuredOutputs;
  const emulable =
    (field === Param.ResponseFormat || field === Param.StructuredOutputs) &&
    (mode === StructuredOutputs.Tool || mode === StructuredOutputs.Prompt) &&
    responseFormatType(req) !== undefined;
  if (emulable) {
    return { field, disposition: Disposition.Emulate, reason: `rewritten as ${mode}` };
  }
  if (policy.requireParameters) {
    return { field, disposition: Disposition.Refuse, reason: "unsupported and provider.require_parameters is true" };
  }
  return { field, disposition: Disposition.Drop, reason: "unsupported by this model" };
}

export type PolicyOutcome = {
  readonly decisions: readonly FieldDecision[];
  /** The report with `dropped` and `emulated` filled in; a converter appends its `adjusted` entries. */
  readonly report: ConversionReport;
};

/**
 * Decide every set parameter: the always-refuse list first, then each field's disposition. One refusal ends it.
 * A converter then drops what is `drop`, rewrites what is `emulate`, and maps what is `pass`.
 */
export function applyPolicy(
  req: ChatRequest,
  caps: ConverterCapabilities,
  policy: { readonly requireParameters: boolean },
): Result<PolicyOutcome, ConversionRefusal> {
  const refused = alwaysRefused(req, caps);
  if (refused !== null) {
    return fail(refused);
  }
  const report = emptyReport();
  const decisions: FieldDecision[] = [];
  for (const field of requestedParameters(req)) {
    const decision = dispositionOf(field, req, caps, policy);
    decisions.push(decision);
    if (decision.disposition === Disposition.Refuse) {
      return fail({ field, message: decision.reason });
    }
    if (decision.disposition === Disposition.Drop) {
      report.dropped.push({ field, reason: decision.reason });
    } else if (decision.disposition === Disposition.Emulate) {
      report.emulated.push({ field, as: decision.reason });
    }
  }
  return ok({ decisions, report });
}
