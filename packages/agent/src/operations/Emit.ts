import type { AiCallError } from "@agent-harness/core";
import { OperationEventKind } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import type { AiGraphStep } from "../engine/Step";
import type { AiEmitter } from "../events/Emitter";
import { AiOperationCompletedEvent, AiOperationFailedEvent, AiOperationSkippedEvent } from "../events/Kinds";

export type OperationRunEvent = {
  readonly kind: OperationEventKind;
  readonly node: string;
  readonly run: OperationRun;
  readonly attempts: readonly OperationAttempt[];
  readonly error: AiCallError | null;
  readonly required: boolean;
};

export async function emitOperationRunEventTo(emitter: AiEmitter, event: OperationRunEvent): Promise<void> {
  const { kind, ...payload } = event;
  switch (kind) {
    case OperationEventKind.Completed:
      await emitter.emit(AiOperationCompletedEvent, payload);
      return;
    case OperationEventKind.Failed:
      await emitter.emit(AiOperationFailedEvent, payload);
      return;
    case OperationEventKind.Skipped:
      await emitter.emit(AiOperationSkippedEvent, payload);
      return;
  }
}

export async function emitOperationRunEvent(step: AiGraphStep, event: OperationRunEvent): Promise<void> {
  await emitOperationRunEventTo(step.emit, event);
}
