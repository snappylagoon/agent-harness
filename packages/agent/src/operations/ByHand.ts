
import {
  type AiCaller,
  type Clock,
  type AiCallError,
  type IAiGenerator,
  type IdFactory,
  OPERATIONS,
  type OperationId,
} from "@agent-harness/core";
import type { AiClassification, AiCommitSummary, AiDecision, AiFacts, AiSummary, AiTitle, AiTurnSummary } from "@agent-harness/core/Authoring";
import type { AiOperationInput } from "@agent-harness/core/Authoring";
import { OperationTrigger } from "@agent-harness/core/Authoring";
import { isAgentContext, sentMessagesOf } from "../AgentSupport";
import type { IAiCompactionHost } from "../default/compaction/Host";
import { compactByHand } from "../default/compaction/Manual";
import type { CompactionIo } from "../default/compaction/Pass";
import type { CompactionOutcome } from "../default/compaction/Manual";
import { AiEmitter } from "../events/Emitter";
import type { AiEventSink } from "../events/Emitter";
import type { IPromptSource } from "../prompts/Source";
import { aiTurnSpendOperationsTokens } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { hiddenIds, knownFacts } from "../records/Messages";
import { givenStatements } from "../records/Recall";
import type { AiAgentDefaults } from "../Request";
import { messagesOf } from "@agent-harness/core/Authoring";
import type { ClassifyInput, CommitSummaryInput, DecideInput, ExtractInput, InputExtras, SessionSummaryInput, TitleInput, TurnSummaryInput } from "./Chat";
import type { ExecutorMap } from "./Executor";
import { runOperation } from "./RunOperation";
import type { OperationDefinition } from "./RunOperation";
import { standaloneOperationContext, valueOrError } from "./Standalone";
import { placedOperations } from "./Wire";

export type ByHandDeps = {
  readonly agentId: string;
  readonly defaults: AiAgentDefaults;
  readonly prompts: IPromptSource | null;
  readonly redact: ((text: string) => string) | null;
  readonly ids: IdFactory;
  readonly clock: Clock;
  readonly subscribers: readonly AiEventSink[];
  readonly client: () => IAiGenerator;
  readonly executors?: ExecutorMap;
};

type Given = Record<string, unknown>;

export class ByHandOperations {
  constructor(private readonly deps: ByHandDeps) {}

  async title(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiTitle | AiCallError> {
    const messages = isAgentContext(input) ? sentMessagesOf(input) : messagesOf(input);
    const about = typeof given["about"] === "string" ? given["about"] : "";
    const { stop, caller, about: _about, ...extra } = given;
    const value: TitleInput = { messages, about, extra };
    return this.run<TitleInput, AiTitle>(OPERATIONS["title.generate"].id, value, input, { stop, caller }, {});
  }

  async summarize(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiSummary | AiCallError> {
    const { stop, caller, ...extra } = given;
    const value: SessionSummaryInput = { input: isAgentContext(input) ? sentMessagesOf(input) : input, extra };
    return this.run<SessionSummaryInput, AiSummary>(OPERATIONS["summaries.session"].id, value, input, { stop, caller }, {});
  }

  async compact(
    context: AiAgentContext,
    options: {
      readonly instructions?: string | null;
      readonly stop?: Promise<string>;
      readonly host?: IAiCompactionHost | null;
      /** Told of every model call of the pass, for the ledger. */
      readonly calls?: CompactionIo["calls"];
    } = {},
  ): Promise<CompactionOutcome> {
    const controller = new AbortController();
    void options.stop?.then(() => controller.abort());
    return await compactByHand(
      context,
      {
        generator: this.deps.client(),
        prompts: this.deps.prompts,
        redact: this.deps.redact,
        ids: this.deps.ids,
        caller: context.turn.caller,
        signal: controller.signal,
        host: options.host ?? null,
        runningTurnId: null,
        report: null,
        ...(options.calls === undefined ? {} : { calls: options.calls }),
        now: () => this.deps.clock.now(),
      },
      { instructions: options.instructions ?? null },
    );
  }

  async factExtraction(input: AiAgentContext | AiOperationInput, given: Given = {}): Promise<AiFacts | AiCallError> {
    const { stop, caller, known: knownGiven, ...extra } = given;
    const known = [...(Array.isArray(knownGiven) ? (knownGiven as string[]) : [])];
    if (isAgentContext(input)) {
      known.push(...knownFacts(input.messages), ...givenStatements(input.turn.messages));
    }
    const value: ExtractInput = { messages: isAgentContext(input) ? sentMessagesOf(input) : messagesOf(input), known, extra };
    return this.run<ExtractInput, AiFacts>(OPERATIONS["memory.extract"].id, value, input, { stop, caller }, {});
  }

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

  async commitSummary(diff: string, given: Given = {}): Promise<AiCommitSummary | AiCallError> {
    const { stop, caller, ...extra } = given;
    const value: CommitSummaryInput = { diff, extra };
    return this.run<CommitSummaryInput, AiCommitSummary>(OPERATIONS["summaries.commit"].id, value, diff, { stop, caller }, {});
  }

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
