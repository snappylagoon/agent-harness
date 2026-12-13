import { OPERATIONS, type AspectId, type OperationId } from "@agent-harness/core";
import type { OperationTrigger } from "@agent-harness/core/operations/Run";
import type { AiGraphStep } from "../engine/Step";
import { aiTurnSpendOperationsTokens } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { operationSettings } from "../records/Settings";
import type { OperationsSettings } from "../records/Settings";
import { chatExecutors } from "./Chat";
import { decisionExecutors } from "./Decision";
import { emitOperationRunEvent } from "./Emit";
import type { ExecutorMap } from "./Executor";
import type { HistoryBounds, IOperationHistory } from "./History";
import type { OperationContext } from "./RunOperation";

/** What a node adds to the context of a run beyond what the turn gives it. */
export type NodeRun = {
  /** The operation the node runs. */
  readonly operation: OperationId;
  /** The node's name on the event. */
  readonly node: string;
  readonly trigger: OperationTrigger;
  readonly history?: IOperationHistory;
  readonly historyBounds?: HistoryBounds;
  /** Executors added to the chat one (a decision model; a test's fake). */
  readonly executors?: ExecutorMap;
};

/**
 * The settings for an operation a graph or a caller places on purpose. The table's defaults say whether the sessions layer puts
 * an operation in a graph; a node that is placed runs unless a layer switched it off (`enabled: false` on the operation, or on its
 * aspect), as before the operations had an `enabled` of their own.
 */
export function placedOperations(operations: OperationsSettings | undefined, id: OperationId): OperationsSettings | undefined {
  if (operationSettings(operations, id).enabled) {
    return operations;
  }
  const entry = OPERATIONS[id];
  const aspect = (operations?.[entry.aspect as AspectId] ?? {}) as { enabled?: boolean; operations?: Record<string, { enabled?: boolean }> };
  const own = aspect.operations?.[entry.operation] ?? {};
  if (aspect.enabled === false || own.enabled === false) {
    return operations;
  }
  return { ...operations, [entry.aspect]: { ...aspect, operations: { ...aspect.operations, [entry.operation]: { ...own, enabled: true } } } } as OperationsSettings;
}

/**
 * The context of a run inside a turn: the turn's settings, prompts, model client and redactor, its allowance for side calls,
 * and a signal that aborts when the turn is canceled. The tenant is the sessions layer's to fill in when it stores the run.
 */
export function operationContextOf(step: AiGraphStep, context: AiAgentContext, run: NodeRun): OperationContext {
  const controller = new AbortController();
  if (step.cancellation.requested !== null) {
    controller.abort();
  } else {
    void step.cancellation.wait().then(() => controller.abort());
  }
  const session = context.conversationId ?? "";
  return {
    tenant: "",
    sessionId: session,
    timelineId: session,
    turnId: step.emit.turnId,
    trigger: run.trigger,
    node: run.node,
    operations: placedOperations(context.settings.operations, run.operation),
    main: context.settings.modelId,
    executors: chatExecutors({ client: step.generator, caller: context.turn.caller, redact: step.redact }, { ...decisionExecutors({ client: step.generator, redact: step.redact }), ...run.executors }),
    prompts: step.prompts,
    sideBudget: { cap: context.budget.maxOperationTokens, spent: () => aiTurnSpendOperationsTokens(context.turn.spend) },
    ...(run.history === undefined ? {} : { history: run.history }),
    ...(run.historyBounds === undefined ? {} : { historyBounds: run.historyBounds }),
    signal: controller.signal,
    emit: (event) => emitOperationRunEvent(step, event),
    now: () => step.clock.now(),
  };
}
