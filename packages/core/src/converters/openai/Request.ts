/**
 * `ChatRequest` to an OpenAI-shaped body: nearly the identity. Chat Completions is the base of the chat shape, so the
 * converter filters by capability (what the model does not list is dropped and reported, or refused), renames what the
 * two disagree on, and strips what only OpenRouter knows. For OpenRouter itself the body is the request as given: its
 * routing fields (`provider`, `models`, `plugins`, `route`) are the point of sending it there.
 */

import { ChatRole, emptyReport, fail, ok } from "../Converter";
import type { ChatRequest, ConversionRefusal, ConversionReport, RequestContext, Result } from "../Converter";
import { Param, applyPolicy } from "../Policy";
import { OPENAI_SERVICE_TIERS, openAiCapabilities } from "./Capabilities";
import type { OpenAiFactsOf } from "./Capabilities";
import { OpenAiDialect, OpenAiFlavour, openAiRecord } from "./OpenAiWire";
import type { OpenAiWire } from "./OpenAiWire";

const FUNCTION_TOOL = "function";
const SERVICE_TIER_FAST = "fast";
const SERVICE_TIER_PRIORITY = "priority";

/** The request fields that are chat-shape or OpenAI fields and travel as they are. */
const OPENAI_FIELDS: readonly string[] = [
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "logit_bias",
  "logprobs",
  "top_logprobs",
  "seed",
  "stop",
  "response_format",
  "tool_choice",
  "parallel_tool_calls",
  "prediction",
  "modalities",
  "audio",
  "metadata",
  "user",
  "prompt_cache_key",
  "prompt_cache_options",
];

/** What only OpenRouter has: stripped for an OpenAI server, reported when set. */
const OPENROUTER_ONLY: readonly string[] = ["models", "provider", "plugins", "route", "trace", "debug", "deferred_tools", "image_config", "cache_control", "top_k", "min_p", "top_a", "repetition_penalty"];

export type OpenAiRequestOptions = {
  readonly dialect?: OpenAiDialect;
  readonly flavour: OpenAiFlavour;
  readonly factsOf?: OpenAiFactsOf;
  /** The server takes `max_completion_tokens` (OpenAI) or still reads the older `max_tokens` (many compatible servers). */
  readonly maxTokensField?: "max_tokens" | "max_completion_tokens";
};

export type OpenAiChatBody = OpenAiWire;

function refusal(field: string, message: string): ConversionRefusal {
  return { field, message };
}

function hasCacheControl(req: ChatRequest): boolean {
  return JSON.stringify(req.messages).includes('"cache_control"') || JSON.stringify(req.tools ?? []).includes('"cache_control"');
}

function stripCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripCacheControl);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value as OpenAiWire)
        .filter(([key]) => key !== "cache_control")
        .map(([key, entry]) => [key, stripCacheControl(entry)]),
    );
  }
  return value;
}

/** Compatible servers use plain messages; DeepSeek also needs its own assistant reasoning field. */
function plainMessage(message: OpenAiWire, developerRole: boolean, deepSeek: boolean): OpenAiWire {
  const { reasoning: _reasoning, reasoning_details: _details, ...rest } = message;
  const role = rest["role"] === ChatRole.Developer && !developerRole ? ChatRole.System : rest["role"];
  const reasoning = typeof _reasoning === "string" ? _reasoning : Array.isArray(_details)
    ? _details.flatMap((detail) => typeof openAiRecord(detail)["text"] === "string" ? [openAiRecord(detail)["text"]] : []).join("")
    : undefined;
  return { ...rest, role, ...(deepSeek && role === ChatRole.Assistant ? { reasoning_content: reasoning ?? "" } : {}) };
}

export function toOpenAiChatRequest(
  req: ChatRequest,
  ctx: RequestContext,
  options: OpenAiRequestOptions,
): Result<{ readonly body: OpenAiChatBody; readonly report: ConversionReport }, ConversionRefusal> {
  const caps = openAiCapabilities(ctx.model, options.flavour, options.factsOf);
  const decided = applyPolicy(req, caps, ctx.policy);
  if (!decided.ok) {
    return decided;
  }
  const report = emptyReport();
  report.dropped.push(...decided.value.report.dropped);
  report.emulated.push(...decided.value.report.emulated);
  const raw = req as unknown as OpenAiWire;
  const unsupported = new Set(decided.value.decisions.filter((decision) => decision.disposition === "drop").map((decision) => decision.field));

  if (options.flavour === OpenAiFlavour.OpenRouter) {
    // The chat shape is OpenRouter's own: what the model lists is passed, what it does not is left out and reported above.
    const body: OpenAiWire = { ...raw, model: ctx.model.id };
    for (const field of unsupported) {
      delete body[field];
    }
    if (req.stream === true) {
      body["stream_options"] = { ...openAiRecord(raw["stream_options"]), include_usage: true };
    }
    return ok({ body, report });
  }

  const tools = req.tools ?? [];
  if (tools.some((tool) => tool.type !== FUNCTION_TOOL)) {
    return fail(refusal(Param.Tools, "an OpenAI server calls function tools only"));
  }
  for (const field of OPENROUTER_ONLY) {
    const value = raw[field];
    if (value === undefined || value === null || report.dropped.some((entry) => entry.field === field)) {
      continue;
    }
    if (ctx.policy.requireParameters) {
      return fail(refusal(field, "unsupported and provider.require_parameters is true"));
    }
    report.dropped.push({ field, reason: "only OpenRouter takes this" });
  }
  if (hasCacheControl(req) && !report.dropped.some((entry) => entry.field === "cache_control")) {
    if (ctx.policy.requireParameters) {
      return fail(refusal("cache_control", "unsupported and provider.require_parameters is true"));
    }
    report.dropped.push({ field: "cache_control", reason: "an OpenAI server has no cache points: its prefix cache is automatic" });
  }

  const developerRole = options.factsOf?.(ctx.model.id)?.developerRole === true;
  const body: OpenAiWire = {
    model: ctx.model.id,
    messages: stripCacheControl(req.messages.map((message) => plainMessage(message as unknown as OpenAiWire, developerRole, options.dialect === OpenAiDialect.DeepSeek))),
  };
  for (const field of OPENAI_FIELDS) {
    if (raw[field] !== undefined && raw[field] !== null && !unsupported.has(field)) {
      body[field] = raw[field];
    }
  }
  const limit = raw["max_completion_tokens"] ?? raw["max_tokens"];
  if (limit !== undefined && limit !== null) {
    body[options.maxTokensField ?? "max_completion_tokens"] = limit;
  }
  if (tools.length > 0 && !unsupported.has(Param.Tools)) {
    body["tools"] = stripCacheControl(
      tools.map((tool) => {
        const { defer_loading: _deferred, ...rest } = tool as unknown as OpenAiWire;
        const { defer_loading: _inner, ...fn } = (rest["function"] ?? {}) as OpenAiWire;
        return { ...rest, function: fn };
      }),
    );
  }
  const effort = req.reasoning?.effort ?? req.reasoning_effort;
  if (effort !== undefined && effort !== null && !unsupported.has(Param.Reasoning)) {
    if (options.dialect === OpenAiDialect.DeepSeek) {
      body["thinking"] = { type: effort === "none" ? "disabled" : "enabled" };
      if (effort !== "none") body["reasoning_effort"] = effort;
    } else {
      body["reasoning_effort"] = effort;
    }
  }
  if (req.reasoning?.max_tokens !== undefined && req.reasoning.max_tokens !== null) {
    report.dropped.push({ field: "reasoning.max_tokens", reason: "Chat Completions has no thinking budget" });
  }
  const tier = req.service_tier;
  if (tier !== undefined && tier !== null) {
    const mapped = tier === SERVICE_TIER_FAST ? SERVICE_TIER_PRIORITY : tier;
    if (OPENAI_SERVICE_TIERS.has(mapped)) {
      body["service_tier"] = mapped;
      if (mapped !== tier) {
        report.adjusted.push({ field: "service_tier", from: tier, to: mapped, reason: "fast is an alias of priority" });
      }
    } else if (ctx.policy.requireParameters) {
      return fail(refusal("service_tier", `${tier} has no equivalent and provider.require_parameters is true`));
    } else {
      report.dropped.push({ field: "service_tier", reason: `${tier} has no equivalent` });
    }
  }
  if (req.session_id !== undefined && req.session_id !== null && body["prompt_cache_key"] === undefined) {
    // sticky routing parity: the session is the cache key when the caller gave none
    body["prompt_cache_key"] = req.session_id;
    report.adjusted.push({ field: "session_id", from: req.session_id, to: "prompt_cache_key", reason: "no cache key was given" });
  }
  if (req.stream === true) {
    body["stream"] = true;
    body["stream_options"] = { include_usage: true };
  }
  return ok({ body, report });
}
