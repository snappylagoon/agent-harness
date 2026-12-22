
import type { AiCallError, AiExtension, AiMessage, OperationId } from "@agent-harness/core";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { OperationRun } from "@agent-harness/core/operations/Run";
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

export type Settled = { readonly address: string };

export type AspectInit = {
  name?: string | null;
  of?: AiRead | null;
  required?: boolean;
  history?: IOperationHistory;
  executors?: ExecutorMap;
  trigger?: OperationTrigger;
};

export abstract class AspectNode<I, V extends Settled, K extends AiExtension> extends AiNode {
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

  protected definition(): OperationDefinition<I, V> {
    return { id: this.operationId, required: this.required };
  }

  protected abstract chooseInput(messages: readonly AiMessage[], context: AiAgentContext, step: AiGraphStep): I | null;

  protected abstract record(result: V, step: AiGraphStep, context: AiAgentContext, run: OperationRun): Promise<K | readonly K[]>;

  /** Records written with no operation run at all (no model call). null: run the operation. */
  protected shortcut(_context: AiAgentContext, _step: AiGraphStep): readonly K[] | null {
    return null;
  }

  protected skips(_context: AiAgentContext, _step: AiGraphStep): boolean {
    return false;
  }

  protected async fallback(_step: AiGraphStep, _context: AiAgentContext): Promise<AiNodeOutput> {
    return AiNodeOutput.success();
  }

  /** How long one attempt may take. Unset: the engine's default for operations. */
  protected readonly timeoutMs: number | undefined = undefined;

  protected optionsOf(context: AiAgentContext): Readonly<Record<string, unknown>> {
    return operationSettings(context.settings.operations, this.operationId).options as Record<string, unknown>;
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    if (this.skips(context, step)) {
      return AiNodeOutput.success();
    }
    const direct = this.shortcut(context, step);
    if (direct !== null) {
      return direct.length === 0 ? AiNodeOutput.success() : AiNodeOutput.success([stepMessage([...direct])]);
    }
    const messages = messagesRead(context, this.of);
    const chosen = this.chooseInput(messages, context, step);
    const definition = this.definition();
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
        ...(this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs }),
      }),
    );
    return this.applied(outcome, step, context);
  }

  private async applied(outcome: OperationOutcome<V>, step: AiGraphStep, context: AiAgentContext): Promise<AiNodeOutput> {
    if (outcome.run.skipReason === OperationSkipReason.Canceled) {
      return AiNodeOutput.canceled(outcome.error?.message ?? "canceled");
    }
    if (outcome.run.status === OperationRunStatus.Ok && outcome.value !== undefined) {
      const recorded = await this.record(outcome.value, step, context, outcome.run);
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
