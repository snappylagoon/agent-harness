import { AiUsageSchema, AiRole, aiMessageModelText, aiMessageText, type AiMessage, OPERATIONS, shown } from "@agent-harness/core";
import { OperationDecidedBy, OperationEventKind, OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/operations/Run";
import type { AiTitle } from "@agent-harness/core/operations/Results";
import { FIRST_SENTENCE, firstSentence } from "@agent-harness/core/operations/Title";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import type { TitleInput } from "../../operations/Chat";
import { aiAgentContextSentMessages } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { AiTitledSchema, stepMessage, titled } from "../../records/Messages";
import type { AiTitled } from "../../records/Messages";
import { AspectNode } from "./AspectNode";
import type { AspectInit } from "./AspectNode";
import { emitOperationRunEvent } from "../../operations/Emit";
import { AiRead } from "./Read";

export const SYSTEM_PROMPT_CHARS = 2000;

export class Title extends AspectNode<TitleInput, AiTitle, AiTitled> {
  protected readonly operationId = OPERATIONS["title.generate"].id;
  private readonly once: boolean;
  private readonly guidance: string;
  private readonly systemPromptChars: number;
  private readonly extra: Readonly<Record<string, unknown>>;

  constructor(
    init: AspectInit & {
      once?: boolean;
      guidance?: string | null;
      systemPromptChars?: number;
      options?: Readonly<Record<string, unknown>>;
    } = {},
  ) {
    super(OPERATIONS["title.generate"].id, init, AiRead.LastUser);
    this.systemPromptChars = init.systemPromptChars ?? SYSTEM_PROMPT_CHARS;
    this.once = init.once ?? false;
    this.guidance = (init.guidance ?? "").trim();
    this.extra = init.options ?? {};
  }

  about(context: AiAgentContext, configured = ""): string {
    const parts: string[] = [];
    const guidance = this.guidance || configured.trim();
    if (guidance) {
      parts.push(`Where the conversation takes place: ${guidance}`);
    }
    const system = context.system !== null ? aiMessageText(context.system).trim() : "";
    if (system) {
      parts.push(`The assistant's instructions (the start of its system prompt):\n${shown(system, this.systemPromptChars)}`);
    }
    return parts.join("\n\n");
  }

  protected override skips(context: AiAgentContext): boolean {
    const current = titled(context.messages);
    return this.once && current !== null && current.address !== FIRST_SENTENCE;
  }

  protected chooseInput(messages: readonly AiMessage[], context: AiAgentContext): TitleInput | null {
    if (messages.length === 0) {
      return null;
    }
    return { messages, about: this.about(context, String(this.optionsOf(context)["guidance"] ?? "")), extra: this.extra };
  }

  protected override async fallback(step: AiGraphStep, context: AiAgentContext): Promise<AiNodeOutput> {
    if (titled(context.messages) !== null) {
      return AiNodeOutput.success();
    }
    return firstSentenceTitle(this.name, step, context);
  }

  protected async record(result: AiTitle): Promise<AiTitled> {
    return AiTitledSchema.parse({ node: this.name, text: result.text, address: result.address, usage: result.usage });
  }
}

async function firstSentenceTitle(node: string, step: AiGraphStep, context: AiAgentContext): Promise<AiNodeOutput> {
  const first = aiAgentContextSentMessages(context).find((m) => m.role === AiRole.USER);
  const text = first !== undefined ? firstSentence(aiMessageModelText(first)) : "";
  if (!text) {
    return AiNodeOutput.success();
  }
  const record = AiTitledSchema.parse({
    node,
    text,
    address: FIRST_SENTENCE,
    usage: AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 }),
  });
  const now = step.clock.now();
  const session = context.conversationId ?? "";
  await emitOperationRunEvent(step, {
    kind: OperationEventKind.Completed,
    node,
    run: {
      id: newRunId(),
      tenant: "",
      sessionId: session,
      timelineId: session,
      turnId: step.emit.turnId,
      aspect: OPERATIONS["title.generate"].aspect,
      operation: OPERATIONS["title.generate"].id,
      trigger: OperationTrigger.Turn,
      status: OperationRunStatus.Ok,
      skipReason: null,
      result: { text, address: FIRST_SENTENCE, usage: record.usage },
      refs: {},
      supersedesRunId: null,
      settingsDigest: "",
      inputDigest: "",
      decidedBy: OperationDecidedBy.Executor,
      startedAt: now,
      finishedAt: now,
    },
    attempts: [],
    error: null,
    required: false,
  });
  return AiNodeOutput.success([stepMessage([record])]);
}

export class FirstTitle extends AiNode {
  constructor(name?: string | null) {
    super(name ?? "first_title");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    if (input.context.settings.operations?.title?.enabled === false || titled(input.context.messages) !== null) {
      return AiNodeOutput.success();
    }
    return firstSentenceTitle(this.name, step, input.context);
  }
}

export const TITLE = new Title();
