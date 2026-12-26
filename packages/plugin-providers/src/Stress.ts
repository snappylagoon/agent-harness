// The `stress` mock provider (docs/specs/investigations/2026-12-23-stress-test-design.md, section 2).
// A chat binding that plays seeded scripts (StressScript.ts) with abort-safe timers. No network, no paid calls.
// Bundle-safe: node:fs only, no import.meta.dir, no worker.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

import { definePlugin } from "@agent-harness/kernel";
import { setDefaultRunningDelegates as setDefaultRunningSubagents, setMaxModelStreams } from "@agent-harness/agent";
import {
  AiCallErrorKind,
  AiProviderModelSchema,
  AiProviderSchema,
  BINDING_SHAPE_CHAT,
  ReasoningDetailType,
  modelSettingsOf,
  AiErrorCode,
  ChatFinishReason,
  aiCallError,
  textInTextOut,
  type AiCallError,
  type ChatRequest,
  type ChatRoute,
  type ChatStreamItem,
  type IAiBinding,
  type ChatResult,
  type ChatStreamChunk,
} from "@agent-harness/core";
import { modelAddress, modelEntry } from "@agent-harness/plugin-models/Entry";
import { bindingEntry } from "./Entry";
import {
  STRESS_DEFAULT_SCRIPTS,
  StressEventKind,
  StressFaultKind,
  StressScriptSchema,
  StressSelectSource,
  planStep,
  selectScript,
  stepFor,
  stressHash,
  type StressEvent,
  type StressScript,
} from "./StressScript";

/** The protocol id of the provider row and the key of its reasoning adapter. */
export const STRESS_PROTOCOL = "stress";
export const STRESS_ENV_LIMITS = "AGENT_HARNESS_STRESS_LIMITS";
export const StressModel = { Scripted: "scripted", Mock: "mock", MockFast: "mock-fast", MockSlow: "mock-slow" } as const;
const SLOW_FACTOR = 5;
const STATS_THROTTLE_MS = 250;
const RESULT_ID = "stress";

/** Resolves true when the signal aborted first. Clears its timer on abort: no timer or promise outlives the abort. */
export function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(true);
  if (ms <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function hangUntilAbort(signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise<void>(() => undefined);
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

export type StressStats = {
  calls: number;
  byModel: Record<string, number>;
  byScript: Record<string, number>;
  faults: Record<string, number>;
  aborted: number;
  bytesStreamed: number;
  maxConcurrentStreams: number;
};

function emptyStats(): StressStats {
  return { calls: 0, byModel: {}, byScript: {}, faults: {}, aborted: 0, bytesStreamed: 0, maxConcurrentStreams: 0 };
}

function bump(table: Record<string, number>, key: string): void {
  table[key] = (table[key] ?? 0) + 1;
}

export type StressBindingOptions = {
  readonly seed?: string | number;
  readonly defaultScript?: string;
  readonly scripts?: Readonly<Record<string, StressScript>>;
  readonly statsFile?: string;
};

type SessionState = { calls: number; turnCalls: number; turns: number };

type MessageLike = { role?: string; content?: unknown };

function textOfContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = (content as { type?: string; text?: string }[]).filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text as string);
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  return undefined;
}

function stringField(source: unknown, key: string): string | undefined {
  const value = (source as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The text from the first line that starts with the control marker, or undefined. A project chat puts a note block before the person's text, so the control line is not always the first line. */
export function controlTail(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const at = text.search(/(^|\n)[ \t]*@stress/);
  return at < 0 ? undefined : text.slice(text.indexOf("@stress", at));
}

export class StressBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  readonly stats: StressStats = emptyStats();

  private readonly sessions = new Map<string, SessionState>();

  private running = 0;

  private lastFlush = 0;

  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: StressBindingOptions = {}) {}

  /** The control line text, the first user message text and the session key of a request. */
  private inspect(request: ChatRequest): { controlText: string | undefined; sessionId: string; metadataScript: unknown } {
    const messages = request.messages as unknown as MessageLike[];
    const users = messages.filter((message) => message.role === "user").map((message) => textOfContent(message.content));
    const controlText = users.map(controlTail).find((text) => text !== undefined) ?? users[0];
    const metadata = (request as { metadata?: unknown }).metadata;
    const explicit = stringField(request, "session_id") ?? stringField(request, "user") ?? stringField(metadata, "session_id");
    const sessionId = explicit ?? `first:${stressHash(users[0] ?? "").toString(16)}`;
    return { controlText, sessionId, metadataScript: (metadata as Record<string, unknown> | undefined)?.stress_script };
  }

  private plan(request: ChatRequest): { events: StressEvent[]; script: string; model: string; factor: number } {
    const { controlText, sessionId, metadataScript } = this.inspect(request);
    const selected = selectScript({ ...(controlText === undefined ? {} : { controlText }), sessionMetadataScript: metadataScript, sessionId });
    let script = selected.script;
    let name = selected.name ?? selected.source;
    const custom = this.options.scripts ?? {};
    if (selected.source === StressSelectSource.Default) {
      const wanted = this.options.defaultScript;
      const pick = wanted === undefined ? undefined : (custom[wanted] ?? STRESS_DEFAULT_SCRIPTS[wanted]);
      if (pick !== undefined) {
        script = pick;
        name = wanted as string;
      }
    }
    const state = this.sessions.get(sessionId) ?? { calls: 0, turnCalls: 0, turns: 0 };
    this.sessions.set(sessionId, state);
    const last = (request.messages as unknown as MessageLike[])[request.messages.length - 1];
    const hasToolResults = last?.role === "tool";
    if (!hasToolResults) {
      state.turnCalls = 0;
      state.turns += 1;
    }
    const step = stepFor(script, state.turnCalls, hasToolResults, state.turns > 1);
    const callIndex = state.calls;
    state.calls += 1;
    state.turnCalls += 1;
    const model = request.model ?? "unknown";
    const factor = model.endsWith(StressModel.MockFast) ? 0 : model.endsWith(StressModel.MockSlow) ? SLOW_FACTOR : 1;
    const events = planStep(step, { seed: script.seed ?? this.options.seed ?? 0, callIndex });
    return { events, script: name, model, factor };
  }

  async generate(request: ChatRequest, route?: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError> {
    let content = "";
    let reasoning = "";
    const tools = new Map<number, { id: string; name: string; arguments: string }>();
    let finish: string = ChatFinishReason.Stop;
    let usage: ChatStreamChunk["usage"];
    for await (const item of this.stream(request, route as ChatRoute, signal)) {
      if ("kind" in item && "retryable" in item) return item as AiCallError;
      const chunk = (item as { chunk: ChatStreamChunk }).chunk;
      const choice = chunk.choices[0];
      const delta = (choice?.delta ?? {}) as { content?: string; reasoning?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] };
      content += delta.content ?? "";
      reasoning += delta.reasoning ?? "";
      for (const piece of delta.tool_calls ?? []) {
        const call = tools.get(piece.index) ?? { id: "", name: "", arguments: "" };
        call.id = piece.id ?? call.id;
        call.name = piece.function?.name ?? call.name;
        call.arguments += piece.function?.arguments ?? "";
        tools.set(piece.index, call);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (chunk.usage) usage = chunk.usage;
    }
    return {
      id: RESULT_ID,
      object: "chat.completion",
      created: 0,
      model: request.model ?? "stress",
      choices: [
        {
          index: 0,
          finish_reason: finish,
          message: {
            role: "assistant",
            content: content.length > 0 ? content : null,
            ...(reasoning.length > 0 ? { reasoning } : {}),
            ...(tools.size === 0 ? {} : { tool_calls: [...tools.values()].map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })) }),
          },
        },
      ],
      ...(usage === undefined ? {} : { usage }),
    } as ChatResult;
  }

  async *stream(request: ChatRequest, _route?: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const { events, script, model, factor } = this.plan(request);
    this.stats.calls += 1;
    bump(this.stats.byModel, model);
    bump(this.stats.byScript, script);
    this.running += 1;
    this.stats.maxConcurrentStreams = Math.max(this.stats.maxConcurrentStreams, this.running);
    let aborted = false;
    try {
      let clock = 0;
      let roleSent = false;
      for (const event of events) {
        if (event.kind === StressEventKind.Fault && event.fault === StressFaultKind.Hang) {
          bump(this.stats.faults, event.fault);
          await hangUntilAbort(signal);
          aborted = true;
          return;
        }
        if (await sleep(Math.max(0, event.afterMs - clock) * factor, signal)) {
          aborted = true;
          return;
        }
        clock = event.afterMs;
        if (event.kind === StressEventKind.Fault) {
          bump(this.stats.faults, event.fault as string);
          const error = faultError(event.fault as StressFaultKind);
          if (error !== undefined) yield error;
          return;
        }
        if (!roleSent) {
          roleSent = true;
          yield this.chunk(request, { role: "assistant" }, null);
        }
        yield this.eventChunk(request, event);
      }
    } finally {
      this.running -= 1;
      if (aborted || signal?.aborted) this.stats.aborted += 1;
      this.flushSoon();
    }
  }

  private chunk(request: ChatRequest, delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): ChatStreamItem {
    this.stats.bytesStreamed += JSON.stringify(delta).length;
    return {
      chunk: {
        id: RESULT_ID,
        object: "chat.completion.chunk",
        created: 0,
        model: request.model ?? "stress",
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(usage === undefined ? {} : { usage }),
      } as ChatStreamChunk,
    };
  }

  private eventChunk(request: ChatRequest, event: StressEvent): ChatStreamItem {
    switch (event.kind) {
      case StressEventKind.ThinkingDelta:
        return this.chunk(request, {
          reasoning: event.text,
          reasoning_details: [{ type: ReasoningDetailType.Text, text: event.text, index: 0, ...(event.signature === undefined ? {} : { signature: event.signature }) }],
        }, null);
      case StressEventKind.TextDelta:
        return this.chunk(request, { content: event.text }, null);
      case StressEventKind.ToolCallStart:
        return this.chunk(request, { tool_calls: [{ index: event.index, id: event.id, type: "function", function: { name: event.name, arguments: "" } }] }, null);
      case StressEventKind.ToolArgsDelta:
        return this.chunk(request, { tool_calls: [{ index: event.index, function: { arguments: event.text } }] }, null);
      default: {
        const usage = event.usage ?? { input: 0, output: 0 };
        return this.chunk(request, {}, event.finishReason ?? ChatFinishReason.Stop, {
          prompt_tokens: usage.input,
          completion_tokens: usage.output,
          total_tokens: usage.input + usage.output,
        });
      }
    }
  }

  /** Write the stats file now (atomic: temp file, then rename). No-op without a statsFile. */
  flush(): void {
    const file = this.options.statsFile;
    if (file === undefined) return;
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    this.lastFlush = Date.now();
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.stats));
      renameSync(temp, file);
    } catch {
      // a stats file that cannot be written must not fail a model call
    }
  }

  private flushSoon(): void {
    if (this.options.statsFile === undefined || this.flushTimer !== undefined) return;
    const wait = STATS_THROTTLE_MS - (Date.now() - this.lastFlush);
    if (wait <= 0) {
      this.flush();
      return;
    }
    this.flushTimer = setTimeout(() => this.flush(), wait);
    this.flushTimer.unref?.();
  }
}

/** The error a fault yields; undefined for a fault that only ends the stream (stream_cut). */
function faultError(fault: StressFaultKind): AiCallError | undefined {
  switch (fault) {
    case StressFaultKind.Http429:
      return aiCallError({ kind: AiCallErrorKind.Throttle, code: AiErrorCode.RateLimited, message: "stress: too many requests", retryable: true, status: 429 });
    case StressFaultKind.Http500:
      return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.HttpError, message: "stress: internal server error", retryable: true, status: 500 });
    case StressFaultKind.Validation:
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "stress: ValidationException", retryable: false, status: 400, errorType: "ValidationException" });
    default:
      return undefined;
  }
}

function limitsFromEnv(): z.output<typeof LimitsSchema> | undefined {
  const raw = process.env[STRESS_ENV_LIMITS];
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = LimitsSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : undefined;
}

const LimitsSchema = z.strictObject({
  modelStreams: z.number().int().min(1).optional(),
  runningSubagents: z.number().int().min(1).optional(),
  runningDelegates: z.number().int().min(1).optional(),
});

export const StressOptionsSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).default("stress"),
  model: z.string().min(1).default(StressModel.Scripted),
  seed: z.union([z.string(), z.number()]).default(0),
  defaultScript: z.string().min(1).optional(),
  scripts: z.record(z.string(), StressScriptSchema).default({}),
  statsFile: z.string().min(1).optional(),
  limits: LimitsSchema.optional(),
  contextTokens: z.number().int().min(1).default(200_000),
  outputTokens: z.number().int().min(1).default(64_000),
});
export type StressOptions = z.input<typeof StressOptionsSchema>;

export default definePlugin<StressOptions>({
  name: "provider-stress",
  inject: ["providers", "models"],
  capabilities: [],
  apply(ctx, raw) {
    const options = StressOptionsSchema.parse(raw);
    const limits = options.limits ?? limitsFromEnv();
    if (limits !== undefined) {
      if (limits.modelStreams !== undefined) setMaxModelStreams(limits.modelStreams);
      const runningSubagents = limits.runningSubagents ?? limits.runningDelegates;
      if (runningSubagents !== undefined) setDefaultRunningSubagents(runningSubagents);
    }
    const provider = AiProviderSchema.parse({ id: options.id, protocol: STRESS_PROTOCOL });
    const binding = new StressBinding({
      seed: options.seed,
      ...(options.defaultScript === undefined ? {} : { defaultScript: options.defaultScript }),
      scripts: options.scripts,
      ...(options.statsFile === undefined ? {} : { statsFile: options.statsFile }),
    });
    ctx.providers.register(options.id, bindingEntry(provider, () => binding, "stress mock"), ctx);
    const ids = new Set<string>([options.model, StressModel.Mock, StressModel.MockFast, StressModel.MockSlow]);
    for (const id of ids) {
      const model = AiProviderModelSchema.parse({
        providerId: options.id,
        id,
        settings: modelSettingsOf(textInTextOut({ contextTokens: options.contextTokens, outputTokens: options.outputTokens })),
      });
      ctx.models.register(modelAddress(model), modelEntry(model), ctx);
    }
  },
});
