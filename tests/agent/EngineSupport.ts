import { ManualClock } from "@agent-harness/core/Clock";
import type { AiCallError } from "@agent-harness/core/Errors";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { ChatCallOptions, IAiGenerator } from "@agent-harness/core/Execution";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiStopReason, AiTurnSchema, AiUsageSchema } from "@agent-harness/core/generation/index";
import type { AiTurn, AiUsage } from "@agent-harness/core/generation/index";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { countingIds } from "@agent-harness/core/Ids";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import { aiGraphStep } from "@agent-harness/agent/engine/Step";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import { AiNode, AiNodeOutput } from "@agent-harness/agent/engine/Node";
import type { AiNodeInput } from "@agent-harness/agent/engine/Node";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { STEP } from "@agent-harness/agent/records/Messages";
import { ScriptedModel, scriptedReply } from "../support/ScriptedModel";

export const AT = new Date(Date.UTC(2026, 0, 1));
export const SETTINGS = { modelId: "test:m", maxOutputTokens: 100 };
export const AGENT = { id: "agt-1", name: "Triage" };

/** What a scripted model answers with: a turn, or the error that ends the call. */
export type Scripted = AiTurn | AiCallError;

const USAGE = AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1 });

/** A model answer in text. */
export function answer(
  text: string,
  options: { stop?: AiStopReason; usage?: AiUsage; id?: string } = {},
): AiTurn {
  return AiTurnSchema.parse({
    message: { id: options.id ?? null, role: AiRole.ASSISTANT, content: [{ kind: "text", text }] },
    stopReason: options.stop ?? AiStopReason.EndTurn,
    usage: options.usage ?? USAGE,
  });
}

/** A model answer that asks for one tool. */
export function toolCall(name: string, options: { id?: string; input?: Record<string, unknown> } = {}): AiTurn {
  return AiTurnSchema.parse({
    message: {
      id: null,
      role: AiRole.ASSISTANT,
      content: [{ kind: "tool_use", toolUseId: options.id ?? "tu-1", name, input: options.input ?? {} }],
    },
    stopReason: AiStopReason.ToolUse,
    usage: USAGE,
  });
}

/**
 * A model that answers from a script, in order, and counts its calls. It announces nothing (no `AiCall`), so the loop
 * emits `model.requested` itself.
 */
export class ScriptedGenerator extends ScriptedModel implements IAiGenerator {
  calls = 0;

  /** The chat request of each call, as the client was sent it. */
  readonly requests: ChatRequest[] = [];

  /** Whom each call was made for (`options.caller`), in the order of `requests`. */
  readonly callers: (AiCaller | null)[] = [];

  private readonly script: Scripted[];

  constructor(...script: Scripted[]) {
    super();
    this.script = script;
  }

  private next(request: ChatRequest, options?: ChatCallOptions): Scripted {
    this.callers.push(options?.caller ?? null);
    this.requests.push(request);
    const at = this.calls;
    this.calls += 1;
    return scriptedReply(this.script, at);
  }

  generate(request: ChatRequest, options?: ChatCallOptions): Promise<Scripted> {
    return Promise.resolve(this.next(request, options));
  }

  async *stream(request: ChatRequest, options?: ChatCallOptions): AsyncGenerator<AiStreamEvent> {
    yield this.next(request, options);
  }
}

/** A model that takes its time on every call, so a run can be stopped, or outlived, while it is working. */
export class SlowModel extends ScriptedGenerator {
  /** Resolves when the first call begins to wait: stop a run at a moment that is known, not at a guessed time. */
  readonly started: Promise<void>;
  /** Resolves when the first call's wait is over (the answer is on its way). */
  readonly waited: Promise<void>;
  private markStarted: () => void = () => undefined;
  private markWaited: () => void = () => undefined;

  constructor(
    private readonly delayMs: number,
    ...script: ConstructorParameters<typeof ScriptedGenerator>
  ) {
    super(...script);
    this.started = new Promise((resolve) => (this.markStarted = resolve));
    this.waited = new Promise((resolve) => (this.markWaited = resolve));
  }

  private async wait(): Promise<void> {
    this.markStarted();
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    this.markWaited();
  }

  override async generate(context: Parameters<ScriptedGenerator["generate"]>[0], options?: ChatCallOptions): ReturnType<ScriptedGenerator["generate"]> {
    await this.wait();
    return super.generate(context, options);
  }

  override async *stream(context: Parameters<ScriptedGenerator["stream"]>[0], options?: ChatCallOptions): ReturnType<ScriptedGenerator["stream"]> {
    await this.wait();
    yield* super.stream(context, options);
  }
}

/** A step whose events are collected, over a manual clock and counting ids. */
export function recordingStep(
  generator: IAiGenerator = new ScriptedGenerator(answer("ok")),
  options: { clock?: ManualClock; extra?: Partial<AiGraphStep> } = {},
): { step: AiGraphStep; events: AiAgentEvent[]; clock: ManualClock } {
  const events: AiAgentEvent[] = [];
  const clock = options.clock ?? new ManualClock(AT);
  const emit = new AiEmitter({ agentId: AGENT.id, turnId: "t1", clock, sinks: [(event) => void events.push(event)] });
  const step = aiGraphStep({ agent: AGENT, generator, clock, ids: countingIds("id"), emit, ...options.extra });
  return { step, events, clock };
}

export function user(id: string, text = "hi"): AiMessage {
  return aiMessageFromText(AiRole.USER, text, { id });
}

/** An agent context whose turn is the last `turnLength` of `messages` (one user message when none are given). */
export function agentContext(
  messages: readonly AiMessage[] = [user("m-1", "Go.")],
  options: { turnLength?: number; budget?: object; spend?: object; turn?: object } = {},
): AiAgentContext {
  const turnLength = options.turnLength ?? messages.length;
  const turn = messages.slice(messages.length - turnLength);
  return AiAgentContextSchema.parse({
    messages,
    settings: SETTINGS,
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
    turn: {
      messages: turn,
      settings: SETTINGS,
      turnId: "t1",
      startedAt: AT,
      ...(options.spend !== undefined ? { spend: options.spend } : {}),
      ...(options.turn ?? {}),
    },
  });
}

/** A test node that does nothing and succeeds, under its own name. */
export class Pick extends AiNode {
  async run(): Promise<AiNodeOutput> {
    return AiNodeOutput.success();
  }
}

/** A test node that answers with a message asking for a tool, or with one that does not. */
export class Asks extends AiNode {
  constructor(
    name: string,
    private readonly asks: boolean,
  ) {
    super(name);
  }

  async run(_input: AiNodeInput): Promise<AiNodeOutput> {
    return AiNodeOutput.success([(this.asks ? toolCall("lookup") : answer("Hi.")).message]);
  }
}

/** `Asks`, as a model call: the graph checks the budget before it and counts a step. */
export class Spends extends Asks {
  override readonly spends: boolean = true;
}

export function kinds(events: readonly AiAgentEvent[]): string[] {
  return events.map((event) => event.kind);
}

export { STEP };

/** The events of one kind, narrowed to it. */
export function eventsOf<K extends AiAgentEvent["kind"]>(events: readonly AiAgentEvent[], kind: K): Extract<AiAgentEvent, { kind: K }>[] {
  return events.filter((event): event is Extract<AiAgentEvent, { kind: K }> => event.kind === kind);
}

function contentTexts(content: unknown): string[] {
  if (typeof content === "string") {
    return [content];
  }
  return Array.isArray(content) ? content.flatMap((part: { type?: string; text?: string }) => (part.type === "text" ? [part.text ?? ""] : [])) : [];
}

/** The names of the tools a chat request declares, in order. */
export const chatToolNames = (request: ChatRequest): string[] => (request.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);

/** The text parts of the request's conversation messages (the system and the tool results are not in it), in order. */
export const chatTexts = (request: ChatRequest): string[] =>
  request.messages.flatMap((message) => (message.role === "system" || message.role === "tool" ? [] : contentTexts(message.content)));

/** The output of each tool result of the request, in order. */
export const chatToolResults = (request: ChatRequest): string[] =>
  request.messages.flatMap((message) => (message.role === "tool" ? [contentTexts(message.content).join("")] : []));

/** What each conversation message of the request says, as `{ role, text }`: the text parts joined; a tool message has no text of its own. */
export const chatSaid = (request: ChatRequest): { role: string; text: string }[] =>
  request.messages
    .filter((message) => message.role !== "system")
    .map((message) => ({ role: message.role, text: message.role === "tool" ? "" : contentTexts(message.content).join("\n") }));

/** The text of the request's system message; empty when it has none. */
export const chatSystemText = (request: ChatRequest): string =>
  request.messages.flatMap((message) => (message.role === "system" ? contentTexts(message.content) : [])).join("\n");

/** The first tool message of the request, as the JSON of its content; null when there is none. */
export const chatToolMessageJson = (request: ChatRequest | undefined): string | null => {
  const message = request?.messages.find((candidate) => candidate.role === "tool");
  return message === undefined ? null : JSON.stringify(message.content);
};
