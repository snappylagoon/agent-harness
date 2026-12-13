import type { AiCallError } from "@agent-harness/core";
import { OperationEventKind } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import type { AiGraphStep } from "../engine/Step";
import type { AiEmitter } from "../events/Emitter";
import { AiOperationCompletedEvent, AiOperationFailedEvent, AiOperationSkippedEvent } from "../events/Kinds";

/** What a finished run reports: one event, carrying the run and its attempts. */
export type OperationRunEvent = {
  readonly kind: OperationEventKind;
  readonly node: string;
  readonly run: OperationRun;
  readonly attempts: readonly OperationAttempt[];
  readonly error: AiCallError | null;
  readonly required: boolean;
};

/** Emits `event` through an emitter as the one `operation.*` event of its kind. */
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

/** Emits `event` through a graph step as the one `operation.*` event of its kind. */
export async function emitOperationRunEvent(step: AiGraphStep, event: OperationRunEvent): Promise<void> {
  await emitOperationRunEventTo(step.emit, event);
}
