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

export type NodeRun = {
  readonly operation: OperationId;
  readonly node: string;
  readonly trigger: OperationTrigger;
  readonly history?: IOperationHistory;
  readonly historyBounds?: HistoryBounds;
  readonly executors?: ExecutorMap;
  readonly timeoutMs?: number;
};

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
    ...(run.timeoutMs === undefined ? {} : { timeoutMs: run.timeoutMs }),
    signal: controller.signal,
    emit: (event) => emitOperationRunEvent(step, event),
    now: () => step.clock.now(),
  };
}
