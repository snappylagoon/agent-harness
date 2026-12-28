import { appendFileSync } from "node:fs";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import type { ChatCallOptions, IAiGenerator } from "@agent-harness/core/Execution";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { aiCallError, isAiCallError } from "@agent-harness/core/generation/index";
import type { AiTurn } from "@agent-harness/core/generation/index";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";

import { Operation, operationOf } from "./Integration";

export const WINDOW_TOKENS = 16_000;
export const REPLY_TOKENS = 2000;
export const AGENT_MARKER = "compaction-live test agent";

export type Call = { readonly operation: Operation; readonly input: number; readonly output: number };

export type Injection = {
  readonly operation: Operation;
  /** fail: the call returns an error. hang: the call waits `ms` (so a cancel lands in it), then goes on. */
  readonly kind: "fail" | "hang";
  readonly ms?: number;
  /** Only the calls whose request text passes; every call of the operation without it. */
  readonly when?: (text: string) => boolean;
  readonly onReached?: () => void;
};

/** One limit shared by every scenario of a run, so a loop cannot spend without end. */
export type CallBudget = { left: number };

export function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("\n") : "";
}

/** Counts and limits every model call of one scenario; the declared window is enforced here, not by the provider. */
export class Meter {
  readonly calls: Call[] = [];
  readonly violations: string[] = [];
  /** The message ids each turn summary read, by its first request: a correction or a retry of it is the same entry. */
  readonly summarized = new Map<string, readonly string[]>();
  injection: Injection | null = null;
  capped = 0;
  private opened = 0;

  constructor(
    private readonly maxCalls: number,
    private readonly budget: CallBudget,
    private readonly log: (line: string) => void,
    /** A JSON lines file that takes the request and the reply of each call, to find the cause of a failure. */
    private readonly dump: string | null = null,
  ) {}

  count(operation: Operation): number {
    return this.calls.filter((call) => call.operation === operation).length;
  }

  summary(): string {
    const all = Object.values(Operation).map((operation) => `${operation}=${this.count(operation)}`);
    return `${all.join(" ")} largestInput=${Math.max(0, ...this.calls.map((call) => call.input))}`;
  }

  /** The client the harness is given: the declared window on capabilities, the reply limit, and the checks. */
  wrap<T extends IAiGenerator>(inner: T): T {
    const own: Record<string, unknown> = {
      capabilities: async (modelId: string) => {
        const found = await inner.capabilities(modelId);
        if (isAiCallError(found)) {
          return found;
        }
        return {
          ...found,
          input: { ...found.input, maxTokens: WINDOW_TOKENS, maxPromptTokens: WINDOW_TOKENS },
          output: { ...found.output, maxTokens: REPLY_TOKENS },
        };
      },
      textSettings: async (address: string, values: Readonly<Record<string, unknown>> = {}) => {
        const made = await inner.textSettings(address, values);
        return isAiCallError(made) ? made : { ...made, maxOutputTokens: Math.min(made.maxOutputTokens, REPLY_TOKENS) };
      },
      generate: async (request: ChatRequest, options?: ChatCallOptions): Promise<AiTurn | AiCallError> => {
        const open = await this.open(request);
        return "request" in open ? this.close(open.operation, open.request, await inner.generate(open.request, options)) : open;
      },
      stream: (request: ChatRequest, options?: ChatCallOptions): AsyncIterable<AiStreamEvent> => this.streamed(inner, request, options),
    };
    return new Proxy(inner, {
      get: (target, key) => {
        if (typeof key === "string" && key in own) {
          return own[key];
        }
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  private async *streamed(inner: IAiGenerator, request: ChatRequest, options?: ChatCallOptions): AsyncGenerator<AiStreamEvent> {
    const open = await this.open(request);
    if (!("request" in open)) {
      yield open;
      return;
    }
    for await (const event of inner.stream(open.request, options)) {
      yield isAiCallError(event) || ("usage" in event && "stopReason" in event) ? this.close(open.operation, open.request, event as AiTurn | AiCallError) : event;
    }
  }

  private async open(request: ChatRequest): Promise<{ operation: Operation; request: ChatRequest } | AiCallError> {
    const system = request.messages.filter((message) => message.role === "system").map((message) => textOfContent(message.content)).join("\n");
    const operation = operationOf(system, AGENT_MARKER);
    if (process.env["COMPACTION_LIVE_DEBUG"]) {
      this.log(`debug ${operation} messages=${request.messages.length} system=${JSON.stringify(system.slice(0, 120))}`);
    }
    if (this.opened >= this.maxCalls || this.budget.left <= 0) {
      this.capped += 1;
      return refusal(`call cap reached (${this.maxCalls} per scenario)`);
    }
    this.opened += 1;
    this.budget.left -= 1;
    const injection = this.injection;
    const asks = (): string => request.messages.map((message) => textOfContent(message.content)).join(" ");
    if (injection !== null && injection.operation === operation && (injection.when?.(asks()) ?? true)) {
      this.log(`inject ${injection.kind} into a ${operation} call`);
      injection.onReached?.();
      if (injection.kind === "fail") {
        this.calls.push({ operation, input: 0, output: 0 });
        return refusal(`injected ${operation} failure`);
      }
      await new Promise((done) => setTimeout(done, injection.ms ?? 3000));
    }
    const asked = request as ChatRequest & { max_completion_tokens?: number | null; max_tokens?: number | null };
    const clamped = {
      ...asked,
      ...(typeof asked.max_tokens === "number" ? { max_tokens: Math.min(asked.max_tokens, REPLY_TOKENS) } : {}),
      max_completion_tokens: Math.min(asked.max_completion_tokens ?? REPLY_TOKENS, REPLY_TOKENS),
    };
    return { operation, request: clamped };
  }

  private close(operation: Operation, request: ChatRequest, result: AiTurn | AiCallError): AiTurn | AiCallError {
    if (this.dump !== null) {
      appendFileSync(this.dump, `${JSON.stringify({ call: this.calls.length + 1, operation, request: request.messages, reply: result })}
`);
    }
    if (isAiCallError(result)) {
      this.calls.push({ operation, input: 0, output: 0 });
      this.log(`call ${this.calls.length} ${operation} error: ${result.code}: ${result.message.slice(0, 200)}`);
      return result;
    }
    const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = result.usage;
    const input = inputTokens + cacheReadTokens + cacheWriteTokens;
    if (operation === Operation.TurnSummary) {
      const read = textOfContent(request.messages.find((message) => message.role === "user")?.content);
      const conversation = /<conversation>\n([\s\S]*)<\/conversation>/.exec(read)?.[1] ?? "";
      this.summarized.set(read, [...conversation.matchAll(/^\[([^\]\n]+)\] /gm)].map((match) => match[1]!));
    }
    this.calls.push({ operation, input, output: outputTokens });
    this.log(`call ${this.calls.length} ${operation} in=${input} out=${outputTokens}`);
    if (input > WINDOW_TOKENS) {
      const line = `${operation} call ${this.calls.length} reported ${input} input tokens, over the declared ${WINDOW_TOKENS}`;
      this.violations.push(line);
      this.log(`FAIL ${line}`);
      return refusal(line);
    }
    return result;
  }
}

function refusal(message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message, retryable: false });
}
