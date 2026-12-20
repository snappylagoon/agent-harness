import { type AiCaller, type AiCallError, AiErrorCode, type IAiGenerator, OPERATIONS } from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { AiResolution } from "@agent-harness/core/operations/Results";
import { AiEmitter } from "../events/Emitter";
import type { IPromptSource } from "../prompts/Source";
import type { OperationsSettings } from "../records/Settings";
import { chatExecutors } from "./Chat";
import { decisionExecutors } from "./Decision";
import type { ResolveInput } from "./Chat";
import { emitOperationRunEventTo } from "./Emit";
import type { OperationRunEvent } from "./Emit";
import type { ExecutorMap } from "./Executor";
import type { IOperationHistory } from "./History";
import { runOperation } from "./RunOperation";
import type { OperationContext, OperationOutcome } from "./RunOperation";

export type StandaloneRun = {
  readonly tenant?: string;
  readonly sessionId: string;
  readonly timelineId: string;
  readonly turnId?: string | null;
  readonly trigger?: OperationTrigger;
  readonly node: string;
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
  readonly client: IAiGenerator;
  readonly caller?: AiCaller | null;
  readonly redact?: ((text: string) => string) | null;
  readonly prompts?: IPromptSource | null;
  readonly executors?: ExecutorMap;
  readonly history?: IOperationHistory;
  readonly sideBudget?: OperationContext["sideBudget"];
  readonly signal?: AbortSignal;
  readonly report?: AiEmitter | ((event: OperationRunEvent) => Promise<void>) | null;
  readonly now?: () => Date;
  readonly newId?: () => string;
};

export function standaloneOperationContext(run: StandaloneRun): OperationContext {
  const report = run.report ?? null;
  return {
    tenant: run.tenant ?? "",
    sessionId: run.sessionId,
    timelineId: run.timelineId,
    turnId: run.turnId ?? null,
    trigger: run.trigger ?? OperationTrigger.Manual,
    node: run.node,
    operations: run.operations,
    main: run.main,
    executors: chatExecutors({ client: run.client, caller: run.caller ?? null, redact: run.redact ?? null }, { ...decisionExecutors({ client: run.client, redact: run.redact ?? null }), ...run.executors }),
    prompts: run.prompts ?? null,
    ...(run.sideBudget === undefined ? {} : { sideBudget: run.sideBudget }),
    ...(run.history === undefined ? {} : { history: run.history }),
    ...(run.signal === undefined ? {} : { signal: run.signal }),
    emit: async (event) => {
      if (report instanceof AiEmitter) {
        await emitOperationRunEventTo(report, event);
      } else if (report !== null) {
        await report(event);
      }
    },
    ...(run.now === undefined ? {} : { now: run.now }),
    ...(run.newId === undefined ? {} : { newId: run.newId }),
  };
}

export function valueOrError<V>(outcome: OperationOutcome<V>): V | AiCallError {
  if (outcome.value !== undefined) {
    return outcome.value;
  }
  if (outcome.error !== undefined) {
    return outcome.error;
  }
  const reason = outcome.run.skipReason ?? OperationSkipReason.NotNeeded;
  return aiCallError({
    kind: AiCallErrorKind.Request,
    code: reason === OperationSkipReason.BudgetSpent ? AiErrorCode.BudgetSpent : AiErrorCode.Failed,
    message: `the operation did not run: ${reason}`,
    retryable: false,
  });
}

export async function resolveMemory(input: ResolveInput, run: StandaloneRun): Promise<OperationOutcome<AiResolution>> {
  return runOperation<ResolveInput, AiResolution>(
    {
      id: OPERATIONS["memory.resolve"].id,
      skip: (given) => (given.statement.trim() === "" || given.facts.length === 0 ? OperationSkipReason.NoInput : null),
    },
    input,
    standaloneOperationContext({ ...run, trigger: run.trigger ?? OperationTrigger.Background }),
  );
}
