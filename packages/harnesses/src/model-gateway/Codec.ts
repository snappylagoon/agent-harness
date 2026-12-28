import {
  AiCallErrorKind,
  type AiCallError,
  isAiCallError,
  type AiTurn,
  AiMessageSchema,
  AiRole,
  type AiMessage,
  type AiStreamEvent,
} from "@agent-harness/core/Authoring";
import { isAiTurn } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";


export class GatewayRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayRequestError";
  }
}

export type GatewayRequest = {
  readonly model: string;
  readonly system: string | null;
  readonly messages: readonly AiMessage[];
  readonly tools: readonly AiTool[];
  readonly maxTokens: number | null;
  readonly stream: boolean;
  readonly knobs: Readonly<Record<string, unknown>>;
  readonly cached: ReadonlySet<number>;
  readonly includeUsage: boolean;
  readonly namespaces?: readonly string[];
};

export type EncodeOptions = {
  readonly messageId: string;
  readonly model: string;
  readonly includeUsage?: boolean;
  readonly created?: number;
  readonly namespaces?: readonly string[];
};

export type GatewayFailure = readonly [number, Record<string, unknown>];

export interface IGatewayCodec {
  readonly name: string;
  readonly paths: readonly string[];
  readonly countPath?: string;
  decode(body: unknown): GatewayRequest;
  encodeMessage(generation: AiTurn, options: EncodeOptions): Record<string, unknown>;
  encodeStream(events: AsyncIterable<AiStreamEvent>, options: EncodeOptions): AsyncGenerator<Uint8Array, void, undefined>;
  errorBody(error: AiCallError): GatewayFailure;
  requestErrorBody(message: string): Record<string, unknown>;
  statusBody(status: 401 | 404, message: string): Record<string, unknown>;
  estimate?(body: Readonly<Record<string, unknown>>): number;
}

export type Block = Record<string, unknown>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string {
  return value === undefined || value === null || value === false || value === 0 || value === "" ? "" : String(value);
}

const encoder = new TextEncoder();

export function sse(event: string, data: Readonly<Record<string, unknown>>): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function sseData(data: Readonly<Record<string, unknown>> | "[DONE]"): Uint8Array {
  return encoder.encode(`data: ${data === "[DONE]" ? data : JSON.stringify(data)}\n\n`);
}

export function schemaOf(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) {
    return { type: "object", properties: {} };
  }
  return Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "$schema"));
}

export const CONTEXT_CODES: ReadonlySet<string> = new Set(["context_overflow", "context_window_exceeded"]);

export type FailureClass = "context" | "throttle" | "overloaded" | "invalid" | "server";

export function failureClass(error: AiCallError): FailureClass {
  if (CONTEXT_CODES.has(error.code)) {
    return "context";
  }
  if (error.kind === AiCallErrorKind.Throttle) {
    return "throttle";
  }
  if (error.kind === AiCallErrorKind.Transport && error.retryable) {
    return "overloaded";
  }
  if (error.kind === AiCallErrorKind.Request || error.kind === AiCallErrorKind.ContentFilter) {
    return "invalid";
  }
  return "server";
}

export function promptTokens(usage: AiUsage): number {
  return usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

export class Conversation {
  readonly messages: AiMessage[] = [];
  private readonly instructions: string[] = [];

  instruct(text: string): void {
    if (!text) {
      return;
    }
    if (this.messages.length === 0) {
      this.instructions.push(text);
    } else {
      this.add(AiRole.USER, [{ kind: "text", text }]);
    }
  }

  user(content: readonly AiContent[]): void {
    this.add(AiRole.USER, content);
  }

  assistant(content: readonly AiContent[]): void {
    this.add(AiRole.ASSISTANT, content);
  }

  toolResult(toolUseId: string, output: string, isError = false): void {
    this.add(AiRole.TOOL, [{ kind: "tool_result", toolUseId, output, isError }]);
  }

  get system(): string | null {
    return this.instructions.join("\n\n") || null;
  }

  private add(role: AiRole, content: readonly AiContent[]): void {
    if (content.length === 0) {
      return;
    }
    const last = this.messages[this.messages.length - 1];
    if (last !== undefined && last.role === role) {
      this.messages[this.messages.length - 1] = AiMessageSchema.parse({ role, content: [...last.content, ...content] });
      return;
    }
    this.messages.push(AiMessageSchema.parse({ role, content }));
  }
}

export function argumentsOf(raw: unknown, where: string): Record<string, unknown> {
  if (isRecord(raw)) {
    return { ...raw };
  }
  const text = str(raw);
  if (!text.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GatewayRequestError(`${where}: the arguments are not JSON`);
  }
  if (!isRecord(parsed)) {
    throw new GatewayRequestError(`${where}: the arguments are not a JSON object`);
  }
  return parsed;
}

export function dataUri(url: string): { readonly mediaType: string; readonly data: string } | null {
  const found = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return found === null ? null : { mediaType: found[1] ?? "", data: found[2] ?? "" };
}

export function deltasOf(generation: AiTurn): AiStreamEvent[] {
  const events: AiStreamEvent[] = [];
  generation.message.content.forEach((part, index) => {
    if (part.kind === "text" && part.text) {
      events.push({ kind: "text", index, text: part.text });
      events.push({ kind: "content_stop", index });
    } else if (part.kind === "reasoning") {
      events.push({ kind: "reasoning", index, text: part.text, signature: part.signature, redactedData: part.redactedData });
      events.push({ kind: "content_stop", index });
    } else if (part.kind === "tool_use") {
      events.push({ kind: "tool_use_start", index, toolUseId: part.toolUseId, name: part.name });
      events.push({ kind: "tool_use_input", index, partialJson: JSON.stringify(part.input) });
      events.push({ kind: "content_stop", index });
    }
  });
  events.push({ kind: "message_stop", stopReason: generation.stopReason });
  events.push({ kind: "usage", usage: generation.usage });
  return events;
}

export async function* withContent(events: AsyncIterable<AiStreamEvent>): AsyncGenerator<AiStreamEvent, void, undefined> {
  let said = false;
  for await (const event of events) {
    if (isAiCallError(event)) {
      yield event;
      continue;
    }
    if (isAiTurn(event)) {
      if (!said) {
        yield* deltasOf(event);
      }
    } else if (event.kind === "text" || event.kind === "reasoning" || event.kind === "tool_use_start") {
      said = true;
    }
    yield event;
  }
}
