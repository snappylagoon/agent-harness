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

export type Scripted = AiTurn | AiCallError;

const USAGE = AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1 });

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

export class ScriptedGenerator extends ScriptedModel implements IAiGenerator {
  calls = 0;

  readonly requests: ChatRequest[] = [];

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

export class SlowModel extends ScriptedGenerator {
  readonly started: Promise<void>;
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

export class Pick extends AiNode {
  async run(): Promise<AiNodeOutput> {
    return AiNodeOutput.success();
  }
}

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

export class Spends extends Asks {
  override readonly spends: boolean = true;
}

export function kinds(events: readonly AiAgentEvent[]): string[] {
  return events.map((event) => event.kind);
}

export { STEP };

export function eventsOf<K extends AiAgentEvent["kind"]>(events: readonly AiAgentEvent[], kind: K): Extract<AiAgentEvent, { kind: K }>[] {
  return events.filter((event): event is Extract<AiAgentEvent, { kind: K }> => event.kind === kind);
}

function contentTexts(content: unknown): string[] {
  if (typeof content === "string") {
    return [content];
  }
  return Array.isArray(content) ? content.flatMap((part: { type?: string; text?: string }) => (part.type === "text" ? [part.text ?? ""] : [])) : [];
}

export const chatToolNames = (request: ChatRequest): string[] => (request.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);

export const chatTexts = (request: ChatRequest): string[] =>
  request.messages.flatMap((message) => (message.role === "system" || message.role === "tool" ? [] : contentTexts(message.content)));

export const chatToolResults = (request: ChatRequest): string[] =>
  request.messages.flatMap((message) => (message.role === "tool" ? [contentTexts(message.content).join("")] : []));

export const chatSaid = (request: ChatRequest): { role: string; text: string }[] =>
  request.messages
    .filter((message) => message.role !== "system")
    .map((message) => ({ role: message.role, text: message.role === "tool" ? "" : contentTexts(message.content).join("\n") }));

export const chatSystemText = (request: ChatRequest): string =>
  request.messages.flatMap((message) => (message.role === "system" ? contentTexts(message.content) : [])).join("\n");

export const chatToolMessageJson = (request: ChatRequest | undefined): string | null => {
  const message = request?.messages.find((candidate) => candidate.role === "tool");
  return message === undefined ? null : JSON.stringify(message.content);
};
