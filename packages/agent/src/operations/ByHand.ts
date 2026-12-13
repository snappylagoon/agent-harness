/**
 * The operations an agent runs by hand (`agent.title(...)`, `summarize`, `factExtraction`, `turnSummary`, `classify`,
 * `decide`): what the graph's aspect nodes do, with no graph, on this agent's settings, prompts and redactor. Each is one
 * `runOperation`, reported as the one `operation.*` event to the agent's subscribers. `AiAgent` keeps one-line methods that
 * call these, so its public surface is unchanged.
 */

import {
  type AiCaller,
  type Clock,
  type AiCallError,
  type IAiGenerator,
  type IdFactory,
  OPERATIONS,
  type OperationId,
} from "@agent-harness/core";
import type { AiClassification, AiDecision, AiFacts, AiSummary, AiTitle, AiTurnSummary } from "@agent-harness/core/operations/index";
import type { AiOperationInput } from "@agent-harness/core/operations/Inputs";
import { OperationTrigger } from "@agent-harness/core/operations/Run";
import { isAgentContext, sentMessagesOf } from "../AgentSupport";
import { compactContext } from "../default/nodes/Summarize";
import type { CompactionOutcome } from "../default/nodes/Summarize";
import { AiEmitter } from "../events/Emitter";
import type { AiEventSink } from "../events/Emitter";
import type { IPromptSource } from "../prompts/Source";
import { aiTurnSpendOperationsTokens } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { hiddenIds, knownFacts } from "../records/Messages";
import { givenStatements } from "../records/Recall";
import type { AiAgentDefaults } from "../Request";
import { messagesOf } from "@agent-harness/core/operations/Inputs";
import type { ClassifyInput, DecideInput, ExtractInput, InputExtras, SessionSummaryInput, TitleInput, TurnSummaryInput } from "./Chat";
import type { ExecutorMap } from "./Executor";
import { runOperation } from "./RunOperation";
import type { OperationDefinition } from "./RunOperation";
import { standaloneOperationContext, valueOrError } from "./Standalone";
import { placedOperations } from "./Wire";

/** What the agent hands its by-hand operations: its defaults, prompts, redactor, ids, clock, subscribers and client. */
export type ByHandDeps = {
  readonly agentId: string;
  readonly defaults: AiAgentDefaults;
  readonly prompts: IPromptSource | null;
  readonly redact: ((text: string) => string) | null;
  readonly ids: IdFactory;
  readonly clock: Clock;
  /** The agent's own list: a subscriber added later is heard. */
  readonly subscribers: readonly AiEventSink[];
  /** The client given, else the default one: built on first use. */
  readonly client: () => IAiGenerator;
  /** Executors beside the chat one. */
  readonly executors?: ExecutorMap;
};

type Given = Record<string, unknown>;

export class ByHandOperations {
  constructor(private readonly deps: ByHandDeps) {}

  /**
   * A title for `input` (a context, messages or text), on the model, with the prompt and settings of this agent's
   * `title.generate` operation (those the context carries, when it is one). `caller`, `stop` and the operation's own
   * arguments (`maxWords`, `language`) are passed on.
   */
  async title(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiTitle | AiCallError> {
    const messages = isAgentContext(input) ? sentMessagesOf(input) : messagesOf(input);
    const about = typeof given["about"] === "string" ? given["about"] : "";
    const { stop, caller, about: _about, ...extra } = given;
    const value: TitleInput = { messages, about, extra };
    return this.run<TitleInput, AiTitle>(OPERATIONS["title.generate"].id, value, input, { stop, caller }, {});
  }

  /** A summary of `input`, as the `summaries.session` operation: the text and the messages it covers. It changes nothing. */
  async summarize(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiSummary | AiCallError> {
    const { stop, caller, ...extra } = given;
    const value: SessionSummaryInput = { input: isAgentContext(input) ? sentMessagesOf(input) : input, extra };
    return this.run<SessionSummaryInput, AiSummary>(OPERATIONS["summaries.session"].id, value, input, { stop, caller }, {});
  }

  /**
   * Summarise `context` now, whatever its size, as the `summarize` node would past its threshold (`compactContext`): the
   * outcome says what to store. It changes nothing and emits nothing.
   */
  async compact(context: AiAgentContext, options: { readonly instructions?: string | null; readonly stop?: Promise<string> } = {}): Promise<CompactionOutcome> {
    return await compactContext(
      context,
      {
        generator: this.deps.client(),
        prompts: this.deps.prompts,
        redact: this.deps.redact,
        ids: this.deps.ids,
        caller: context.turn.caller,
        ...(options.stop === undefined ? {} : { stop: options.stop }),
      },
      { instructions: options.instructions ?? null },
    );
  }

  /**
   * What is worth keeping from `input`. Given a context, what its record already holds is not repeated, and what its turn
   * was given from memory (recalled, searched: `givenStatements`) is known, not learned, as the graph's `FactExtraction` node
   * tells it.
   */
  async factExtraction(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiFacts | AiCallError> {
    const { stop, caller, known: knownGiven, ...extra } = given;
    const known = [...(Array.isArray(knownGiven) ? (knownGiven as string[]) : [])];
    if (isAgentContext(input)) {
      known.push(...knownFacts(input.messages), ...givenStatements(input.turn.messages));
    }
    const value: ExtractInput = { messages: isAgentContext(input) ? sentMessagesOf(input) : messagesOf(input), known, extra };
    return this.run<ExtractInput, AiFacts>(OPERATIONS["memory.extract"].id, value, input, { stop, caller }, {});
  }

  /**
   * A short summary of one turn, for search. Given a context, it reads the turn's own messages (what the `turn_summary` node
   * reads), not the whole conversation.
   */
  async turnSummary(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiTurnSummary | AiCallError> {
    const { stop, caller, ...extra } = given;
    let messages;
    if (isAgentContext(input)) {
      const hidden = hiddenIds(input.messages);
      messages = input.turn.messages.filter((m) => m.role.sent && !(m.id !== null && hidden.has(m.id)));
    } else {
      messages = messagesOf(input);
    }
    const value: TurnSummaryInput = { messages, extra };
    return this.run<TurnSummaryInput, AiTurnSummary>(OPERATIONS["summaries.turn"].id, value, input, { stop, caller }, {});
  }

  /** The one of `labels` that fits `input`. */
  async classify(
    input: AiAgentContext | AiOperationInput,
    options: { labels: readonly string[] } & Given,
  ): Promise<AiClassification | AiCallError> {
    const { labels, fallback, stop, caller, ...extra } = options;
    const value: ClassifyInput = {
      text: isAgentContext(input) ? sentMessagesOf(input) : (input as ClassifyInput["text"]),
      labels,
      fallback: typeof fallback === "string" ? fallback : null,
      extra,
    };
    return this.run<ClassifyInput, AiClassification>(
      OPERATIONS["decisions.classify"].id,
      value,
      input,
      { stop, caller },
      { accepts: (result) => labels.includes(result.label) },
    );
  }

  /** Whether the answer to `question` is yes, given `context` if it is about something. */
  async decide(
    question: string,
    options: { context?: AiAgentContext | AiOperationInput | null } & Given = {},
  ): Promise<AiDecision | AiCallError> {
    const { context = null, stop, caller, ...extra } = options;
    const about = isAgentContext(context) ? context : null;
    const read = about !== null ? sentMessagesOf(about) : context === null ? [] : messagesOf(context as AiOperationInput);
    const value: DecideInput = { question, context: read, extra };
    return this.run<DecideInput, AiDecision>(OPERATIONS["decisions.decide"].id, value, about, { stop, caller }, {});
  }

  /**
   * One operation with this agent's settings for it: the model, the prompt, the knobs and the redactor, the context's own
   * when the input is one. Reported as the one `operation.*` event to the subscribers, like a node's.
   */
  private async run<I extends InputExtras, V>(
    id: OperationId,
    value: I,
    about: unknown,
    options: { readonly stop?: unknown; readonly caller?: unknown },
    rules: Partial<OperationDefinition<I, V>>,
  ): Promise<V | AiCallError> {
    const context = isAgentContext(about) ? about : null;
    const caller = (options.caller as AiCaller | null | undefined) ?? context?.turn.caller ?? null;
    const emitter = new AiEmitter({
      agentId: this.deps.agentId,
      turnId: this.deps.ids(),
      clock: this.deps.clock,
      sinks: [...this.deps.subscribers],
      conversationId: context?.conversationId ?? null,
      caller,
    });
    const session = context?.conversationId ?? "";
    const controller = new AbortController();
    const stop = options.stop;
    if (stop instanceof AbortSignal) {
      stop.addEventListener("abort", () => controller.abort(), { once: true });
    } else if (stop !== undefined && stop !== null) {
      void Promise.resolve(stop as Promise<string>).then(() => controller.abort());
    }
    const outcome = await runOperation<I, V>(
      { id, ...rules },
      value,
      standaloneOperationContext({
        sessionId: session,
        timelineId: session,
        turnId: emitter.turnId,
        trigger: OperationTrigger.Manual,
        node: "agent",
        operations: placedOperations(context !== null ? context.settings.operations : this.deps.defaults.operations, id),
        main: context !== null ? context.settings.modelId : this.deps.defaults.model,
        client: this.deps.client(),
        caller,
        redact: this.deps.redact,
        prompts: this.deps.prompts,
        ...(this.deps.executors === undefined ? {} : { executors: this.deps.executors }),
        // the turn's allowance for side calls (`maxOperationTokens`) holds here as in its nodes
        ...(context === null
          ? {}
          : { sideBudget: { cap: context.budget.maxOperationTokens, spent: () => aiTurnSpendOperationsTokens(context.turn.spend) } }),
        signal: controller.signal,
        report: emitter,
        now: () => this.deps.clock.now(),
      }),
    );
    return valueOrError(outcome);
  }
}
