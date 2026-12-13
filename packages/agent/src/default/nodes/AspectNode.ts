/**
 * The aspect nodes: one reusable node for each side call of a conversation, for any graph to wire in.
 *
 *     const TITLE = new Title();                                                // name the conversation
 *     const TRIAGE = new Classify(["billing", "outage", "other"], { name: "triage" });
 *     const ROLLBACK = new Decide("Did the user ask for a rollback?", { name: "rollback" });
 *     const FACTS = new FactExtraction();
 *
 * A node is a thin wrapper on `runOperation`: it chooses the input from the context, `runOperation` runs the operation (the
 * settings, the executor chain, the allowance, the one `operation.*` event carrying the run), and the node applies the result:
 * it **leaves what was found as a record** in a `step` message (`AiTitled`, `AiClassified`, `AiDecided`, `AiFactsExtracted`),
 * so the transcript and a stored context carry it, and a later node or a route reads it by content type (`labelIs`,
 * `decidedYes`, `notTitled`).
 *
 * - **A side call, not a step.** A node does not spend a model *step*; what it used is on its record and in
 *   `AiTurnSpend.operations`, apart from the turn's own usage.
 * - **A failed or skipped operation does not end the turn.** The node records nothing (or its stand-in) and succeeds, so a
 *   title that cannot be made never costs an answer. `required: true` makes a failed run fail the turn with its error.
 * - **`of`** says what a node reads: `AiRead.Transcript`, `Turn`, `LastUser` or `LastAnswer`. Hidden messages and records
 *   are left out, as they are for the model.
 * - **`history`** is a reader of what the operation did before in this session (the titles given, the facts known, the set
 *   loaded). It reaches the side call only, never the main chat request.
 */

import type { AiCallError, AiExtension, AiMessage, OperationId } from "@agent-harness/core";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import type { ExecutorMap } from "../../operations/Executor";
import type { IOperationHistory } from "../../operations/History";
import { runOperation } from "../../operations/RunOperation";
import type { OperationDefinition, OperationOutcome } from "../../operations/RunOperation";
import { operationContextOf } from "../../operations/Wire";
import type { AiAgentContext } from "../../records/Context";
import { operationSettings } from "../../records/Settings";
import { stepMessage } from "../../records/Messages";
import { AiRead, messagesRead } from "./Read";

/** What every aspect result carries. */
export type Settled = { readonly address: string };

export type AspectInit = {
  name?: string | null;
  of?: AiRead | null;
  required?: boolean;
  /** What the operation did before in this session, for the side call. */
  history?: IOperationHistory;
  /** Executors beside the chat one (a decision model); a test wires a fake. */
  executors?: ExecutorMap;
  /** Why the run started (default: inside the turn). */
  trigger?: OperationTrigger;
};

/** What a node makes of one run: the messages to leave, and whether the turn ends. */
export abstract class AspectNode<I, V extends Settled, K extends AiExtension> extends AiNode {
  /** The operation, by its id in the table (`title.generate`). */
  protected abstract readonly operationId: OperationId;
  readonly of: AiRead;
  readonly required: boolean;
  private readonly history: IOperationHistory | undefined;
  private readonly executors: ExecutorMap | undefined;
  private readonly trigger: OperationTrigger;

  constructor(defaultName: string, init: AspectInit = {}, defaultOf: AiRead = AiRead.Transcript) {
    super(init.name ?? defaultName);
    this.of = init.of ?? defaultOf;
    this.required = init.required ?? false;
    this.history = init.history;
    this.executors = init.executors;
    this.trigger = init.trigger ?? OperationTrigger.Turn;
  }

  /** The operation's own rules: what is accepted and when there is nothing to do (`skip`). */
  protected definition(): OperationDefinition<I, V> {
    return { id: this.operationId, required: this.required };
  }

  /** The input this node chooses from what it read, or null when there is nothing to read. */
  protected abstract chooseInput(messages: readonly AiMessage[], context: AiAgentContext, step: AiGraphStep): I | null;

  /** What the node leaves: one record, or several that are stored together in one step message. */
  protected abstract record(result: V, step: AiGraphStep, context: AiAgentContext): Promise<K | readonly K[]>;

  /** Whether this node has nothing to do for `context`: it then makes no run and leaves no record. */
  protected skips(_context: AiAgentContext, _step: AiGraphStep): boolean {
    return false;
  }

  /** What a failed run leaves behind, when it is not `required`: nothing, unless a node has a stand-in. */
  protected async fallback(_step: AiGraphStep, _context: AiAgentContext): Promise<AiNodeOutput> {
    return AiNodeOutput.success();
  }

  /** The options in force for this operation: the table's defaults under the layers'. */
  protected optionsOf(context: AiAgentContext): Readonly<Record<string, unknown>> {
    return operationSettings(context.settings.operations, this.operationId).options as Record<string, unknown>;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    if (this.skips(context, step)) {
      return AiNodeOutput.success();
    }
    const messages = messagesRead(context, this.of);
    const chosen = this.chooseInput(messages, context, step);
    const definition = this.definition();
    // nothing to read is a skipped run (`no_input`), not a call
    const nothing = chosen === null;
    const outcome = await runOperation(
      nothing ? { ...definition, skip: () => OperationSkipReason.NoInput } : definition,
      chosen as I,
      operationContextOf(step, context, {
        operation: this.operationId,
        node: this.name,
        trigger: this.trigger,
        ...(this.history === undefined ? {} : { history: this.history }),
        ...(this.executors === undefined ? {} : { executors: this.executors }),
      }),
    );
    return this.applied(outcome, step, context);
  }

  private async applied(outcome: OperationOutcome<V>, step: AiGraphStep, context: AiAgentContext): Promise<AiNodeOutput> {
    if (outcome.run.skipReason === OperationSkipReason.Canceled) {
      // a cancel is not a failed operation: the turn ends canceled
      return AiNodeOutput.canceled(outcome.error?.message ?? "canceled");
    }
    if (outcome.run.status === OperationRunStatus.Ok && outcome.value !== undefined) {
      const recorded = await this.record(outcome.value, step, context);
      return AiNodeOutput.success([stepMessage(([] as K[]).concat(recorded))]);
    }
    if (outcome.propagate && outcome.error !== undefined) {
      return AiNodeOutput.failed(outcome.error as AiCallError);
    }
    if (outcome.run.status === OperationRunStatus.Failed) {
      return this.fallback(step, context);
    }
    return AiNodeOutput.success();
  }
}
