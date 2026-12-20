import { AiUsageSchema, aiMessageModelText, OPERATIONS, roughTextTokens } from "@agent-harness/core";
import type { AiRecallChoice } from "@agent-harness/core/operations/Results";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import type { AiGraphStep } from "../../engine/Step";
import type { RecallInput } from "../../operations/Chat";
import type { ExecutorMap } from "../../operations/Executor";
import type { IOperationHistory } from "../../operations/History";
import { runOperation } from "../../operations/RunOperation";
import { operationContextOf } from "../../operations/Wire";
import type { AiAgentContext } from "../../records/Context";
import { recalledIn, stepMessage } from "../../records/Messages";
import { AiMemoryRecalledSchema, AiRecalledFactSchema, budgeted, recalledText } from "../../records/Recall";
import type { AiRecallCandidate } from "../../records/Recall";

export class MemoryRecall extends AiNode {
  readonly judge: boolean;
  readonly maxItems: number;
  readonly maxTokens: number;
  private readonly history: IOperationHistory | undefined;
  private readonly executors: ExecutorMap | undefined;

  constructor(
    options: {
      judge?: boolean;
      maxItems?: number;
      maxTokens?: number;
      name?: string | null;
      history?: IOperationHistory;
      executors?: ExecutorMap;
    } = {},
  ) {
    super(options.name ?? OPERATIONS["memory.recall"].id);
    this.judge = options.judge ?? true;
    this.maxItems = options.maxItems ?? 8;
    this.maxTokens = options.maxTokens ?? 1500;
    this.history = options.history;
    this.executors = options.executors;
    if (this.maxItems < 1 || this.maxTokens < 1) {
      throw new Error("a recall injects at least one fact of at least one token, or it is off");
    }
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    const recall = context.turn.recall;
    if (recall === null || recalledIn(context.turn.messages) !== null) {
      return AiNodeOutput.success();
    }
    const candidates = recall.candidates;
    if (candidates.length === 0) {
      return AiNodeOutput.success();
    }
    let chosen: readonly AiRecallCandidate[] = candidates;
    let choice: AiRecallChoice | null = null;
    if (this.judge) {
      const judged = await this.judgeOf(context, step, candidates);
      if (judged === "canceled") {
        return AiNodeOutput.canceled("canceled");
      }
      if (judged === null) {
        chosen = [];
      } else {
        choice = judged;
        const picked = new Set(judged.ids);
        chosen = candidates.filter((c) => picked.has(c.id));
      }
    }
    const facts = budgeted(chosen, this.maxItems, this.maxTokens).map((c) =>
      AiRecalledFactSchema.parse({ id: c.id, kind: c.kind, statement: c.statement }),
    );
    const tokens = facts.length > 0 ? roughTextTokens(recalledText(facts)) : 0;
    const kept = new Set(facts.map((fact) => fact.id));
    const record = AiMemoryRecalledSchema.parse({
      node: this.name,
      facts,
      dropped: candidates.filter((c) => !kept.has(c.id)).map((c) => c.id),
      judged: this.judge,
      address: choice !== null ? choice.address : null,
      usage: choice !== null ? choice.usage : AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 }),
      tokens,
    });
    return AiNodeOutput.success([stepMessage([record])]);
  }

  private async judgeOf(
    context: AiAgentContext,
    step: AiGraphStep,
    candidates: readonly AiRecallCandidate[],
  ): Promise<AiRecallChoice | null | "canceled"> {
    const first = context.turn.messages[0];
    const incoming = first !== undefined ? aiMessageModelText(first) : "";
    const outcome = await runOperation<RecallInput, AiRecallChoice>(
      { id: OPERATIONS["memory.recall"].id },
      { incoming, candidates: candidates.map((c) => [c.id, c.kind, c.statement] as const) },
      operationContextOf(step, context, {
        operation: OPERATIONS["memory.recall"].id,
        node: this.name,
        trigger: OperationTrigger.Turn,
        ...(this.history === undefined ? {} : { history: this.history }),
        ...(this.executors === undefined ? {} : { executors: this.executors }),
      }),
    );
    if (outcome.run.skipReason === OperationSkipReason.Canceled) {
      return "canceled";
    }
    return outcome.run.status === OperationRunStatus.Ok && outcome.value !== undefined ? outcome.value : null;
  }
}
