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

/** The most of the agent's system prompt a title is fitted to, unless the node says otherwise (`systemPromptChars`). */
export const SYSTEM_PROMPT_CHARS = 2000;

/**
 * Name the conversation by what the person asked for: it reads the latest user message (`of` says otherwise), never the
 * answer, so it can run alongside the loop from the moment the turn starts (`Alongside`). With `once: true` it does nothing
 * when the record already holds a model's title: the first request names it.
 *
 * The model is told where the conversation takes place, as background it is never to follow (`title({ about })`): the
 * `guidance` this node was given (a session type's: what kind of conversation this is) and the start of the agent's system
 * prompt (up to `systemPromptChars`, default `SYSTEM_PROMPT_CHARS`; a cut is marked), so "deploy" is named as the platform's engineers mean it.
 */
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

  /** The background a title is fitted to: this node's guidance, then the start of the agent's system prompt. */
  about(context: AiAgentContext, configured = ""): string {
    const parts: string[] = [];
    // the node's own guidance wins over the operation's `guidance` option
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
    // a title a model made is final; the first sentence (`FirstTitle`) is only there until one is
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
    // a title that could not be made is the first sentence of what the person first said: the conversation is never left
    // unnamed. Its record has no cost and the address `FIRST_SENTENCE`, so it is told apart from a model's
    if (titled(context.messages) !== null) {
      // one is already there (the first sentence, from `FirstTitle`): it stays
      return AiNodeOutput.success();
    }
    return firstSentenceTitle(this.name, step, context);
  }

  protected async record(result: AiTitle): Promise<AiTitled> {
    return AiTitledSchema.parse({ node: this.name, text: result.text, address: result.address, usage: result.usage });
  }
}

/**
 * The conversation titled with the first sentence of what the person first said: no model call, no cost. Nothing when there
 * is nothing to say.
 */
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
  // the session's title is a run's result (the journal projects it): the first sentence is a run with no attempt, told apart by its address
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

/**
 * Title the conversation at once, with the first sentence of what the person said: it is there before the model has
 * answered, and it is what stays if `Title` later fails. It does nothing when the record already holds a title.
 */
export class FirstTitle extends AiNode {
  constructor(name?: string | null) {
    super(name ?? "first_title");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    if (titled(input.context.messages) !== null) {
      return AiNodeOutput.success();
    }
    return firstSentenceTitle(this.name, step, input.context);
  }
}

export const TITLE = new Title();
