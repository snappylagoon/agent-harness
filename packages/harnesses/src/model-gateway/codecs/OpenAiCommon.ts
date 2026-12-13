import { repr } from "@agent-harness/core/Base";
import { assertNever } from "@agent-harness/core";
import type { AiCallError } from "@agent-harness/core/Errors";
import { aiToolChoiceAny, aiToolChoiceNamed } from "@agent-harness/core/generation/Settings";
import type { AiToolChoice } from "@agent-harness/core/generation/Settings";
import { AiFileSchema } from "@agent-harness/core/Messages";
import type { AiContent } from "@agent-harness/core/Messages";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { GatewayRequestError, dataUri, failureClass, isRecord, schemaOf, str } from "../Codec";
import type { GatewayFailure } from "../Codec";

/**
 * What the two OpenAI codecs (Chat Completions, Responses) have in common: the error object, an image part, a function
 * tool, the `tool_choice` and the sampling knobs. Pure.
 */

/** OpenAI's error body: `{ error: { message, type, param, code } }`. */
export function openAiError(message: string, type: string, code: string | null): Record<string, unknown> {
  return { error: { message, type, param: null, code } };
}

/** The HTTP status and body an OpenAI client reads for a failed call (its SDKs retry 408, 409, 429 and 5xx). */
export function openAiFailure(error: AiCallError): GatewayFailure {
  const failure = failureClass(error);
  switch (failure) {
    case "context":
      return [400, openAiError(`This model's maximum context length was exceeded: ${error.message}`, "invalid_request_error", "context_length_exceeded")];
    case "throttle":
      return [429, openAiError(error.message, "requests", "rate_limit_exceeded")];
    case "overloaded":
      return [503, openAiError(error.message, "server_error", "server_is_overloaded")];
    case "invalid":
      return [400, openAiError(error.message, "invalid_request_error", error.code)];
    case "server":
      return [500, openAiError(error.message, "server_error", error.code)];
    default:
      return assertNever(failure, "failure class");
  }
}

export function openAiRequestError(message: string): Record<string, unknown> {
  return openAiError(message, "invalid_request_error", null);
}

export function openAiStatus(status: 401 | 404, message: string): Record<string, unknown> {
  return status === 401
    ? openAiError(message, "invalid_request_error", "invalid_api_key")
    : openAiError(message, "invalid_request_error", "not_found");
}

/** An image given as a data URI as a file; a remote URL cannot be fetched here, so it is named. */
export function imagePart(url: string): AiContent {
  const uri = dataUri(url);
  if (uri === null) {
    return { kind: "text", text: "[image from a URL not passed on]" };
  }
  try {
    return AiFileSchema.parse({ mediaType: uri.mediaType, source: { kind: "bytes", data: uri.data }, name: null });
  } catch (error) {
    const issues = (error as { issues?: readonly { message: string }[] }).issues;
    return { kind: "text", text: `[image not passed on: ${issues?.[0]?.message ?? "unreadable"}]` };
  }
}

/** One function tool, from its name, description and JSON schema; a bad one is a bad request. */
export function toolOf(name: string, description: unknown, parameters: unknown): AiTool {
  const parsed = AiToolSchema.safeParse({ name, description: str(description) || name, inputSchema: schemaOf(parameters) });
  if (!parsed.success) {
    throw new GatewayRequestError(`tool ${repr(name)}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return parsed.data;
}

/**
 * `tool_choice` in either OpenAI spelling: `"none"` withdraws the tools, `"required"` or a named function forces a call,
 * `"auto"` leaves the choice to the model.
 */
export function toolChoiceOf(choice: unknown): { readonly none: boolean; readonly choice: AiToolChoice | null } {
  if (choice === "none") {
    return { none: true, choice: null };
  }
  if (choice === "required") {
    return { none: false, choice: aiToolChoiceAny() };
  }
  if (isRecord(choice) && choice.type === "function") {
    const named = isRecord(choice.function) ? str(choice.function.name) : str(choice.name);
    if (named) {
      return { none: false, choice: aiToolChoiceNamed(named) };
    }
  }
  return { none: false, choice: null };
}

/** `temperature`, `top_p` and stop sequences, as the text settings name them. */
export function samplingKnobs(body: Record<string, unknown>): Record<string, unknown> {
  const knobs: Record<string, unknown> = {};
  if (typeof body.temperature === "number") {
    knobs.temperature = body.temperature;
  }
  if (typeof body.top_p === "number") {
    knobs.topP = body.top_p;
  }
  const stop = typeof body.stop === "string" ? [body.stop] : Array.isArray(body.stop) ? body.stop : [];
  const sequences = stop.filter((sequence) => sequence).map(String);
  if (sequences.length > 0) {
    knobs.stopSequences = sequences;
  }
  return knobs;
}

/** A positive integer limit, or `null` when the request does not set one; anything else is a bad request. */
export function limitOf(value: unknown, name: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new GatewayRequestError(`\`${name}\` must be a positive integer`);
  }
  return value;
}

/** What a `tool_result` or a message holds as text: a string, or the text parts of a list. */
export function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter(isRecord)
    .map((part) => (part.type === "text" || part.type === "input_text" || part.type === "output_text" ? str(part.text) : part.type === "refusal" ? str(part.refusal) : ""))
    .filter((part) => part)
    .join("\n");
}
