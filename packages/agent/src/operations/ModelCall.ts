import type { AiCallError } from "@agent-harness/core";
import { OperationRunStatus, OperationSkipReason } from "@agent-harness/core/Authoring";
import type { OperationOutcome } from "./RunOperation";


/** Why a call gave no result: a skip reason (disabled, no_executor, budget_spent, canceled, no_input) or `failed`. */
export type ModelCallFailure = OperationSkipReason | typeof OperationRunStatus.Failed;

export type ModelCallResult<V> =
  | { readonly ok: true; readonly value: V }
  | { readonly ok: false; readonly reason: ModelCallFailure; readonly error: AiCallError | null };

export function modelCallResult<V>(outcome: OperationOutcome<V>): ModelCallResult<V> {
  if (outcome.value !== undefined) {
    return { ok: true, value: outcome.value };
  }
  return { ok: false, reason: outcome.run.skipReason ?? OperationRunStatus.Failed, error: outcome.error ?? null };
}
