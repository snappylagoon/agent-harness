import { repr, assertNever, type AiCallError, AiFileSchema, AiToolSchema } from "@agent-harness/core/Authoring";
import { aiToolChoiceAny, aiToolChoiceNamed } from "@agent-harness/core/generation/Settings";
import type { AiToolChoice } from "@agent-harness/core/generation/Settings";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { GatewayRequestError, dataUri, failureClass, isRecord, schemaOf, str } from "../Codec";
import type { GatewayFailure } from "../Codec";


export function openAiError(message: string, type: string, code: string | null): Record<string, unknown> {
  return { error: { message, type, param: null, code } };
}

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

export function toolOf(name: string, description: unknown, parameters: unknown): AiTool {
  const parsed = AiToolSchema.safeParse({ name, description: str(description) || name, inputSchema: schemaOf(parameters) });
  if (!parsed.success) {
    throw new GatewayRequestError(`tool ${repr(name)}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return parsed.data;
}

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

export function limitOf(value: unknown, name: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new GatewayRequestError(`\`${name}\` must be a positive integer`);
  }
  return value;
}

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
