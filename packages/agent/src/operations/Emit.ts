import type { AiCallError } from "@agent-harness/core";
import { ignoreUnknown } from "@agent-harness/protocol/Never";
import { OperationEventKind } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import type { AiGraphStep } from "../engine/Step";
import type { AiEmitter } from "../events/Emitter";
import { AiOperationCompletedEvent, AiOperationFailedEvent, AiOperationSkippedEvent, AiOperationStartedEvent } from "../events/Kinds";

export type OperationRunEvent =
  | {
      readonly kind: typeof OperationEventKind.Started;
      readonly node: string;
      readonly runId: string;
      readonly operation: string;
      readonly trigger: string;
    }
  | {
      readonly kind: typeof OperationEventKind.Completed | typeof OperationEventKind.Failed | typeof OperationEventKind.Skipped;
      readonly node: string;
      readonly run: OperationRun;
      readonly attempts: readonly OperationAttempt[];
      readonly error: AiCallError | null;
      readonly required: boolean;
    };

export async function emitOperationRunEventTo(emitter: AiEmitter, event: OperationRunEvent): Promise<void> {
  switch (event.kind) {
    case OperationEventKind.Started: {
      const { kind: _kind, ...payload } = event;
      await emitter.emit(AiOperationStartedEvent, payload);
      return;
    }
    case OperationEventKind.Completed: {
      const { kind: _kind, ...payload } = event;
      await emitter.emit(AiOperationCompletedEvent, payload);
      return;
    }
    case OperationEventKind.Failed: {
      const { kind: _kind, ...payload } = event;
      await emitter.emit(AiOperationFailedEvent, payload);
      return;
    }
    case OperationEventKind.Skipped: {
      const { kind: _kind, ...payload } = event;
      await emitter.emit(AiOperationSkippedEvent, payload);
      return;
    }
    default:
      ignoreUnknown(event);
      return;
  }
}

export async function emitOperationRunEvent(step: AiGraphStep, event: OperationRunEvent): Promise<void> {
  await emitOperationRunEventTo(step.emit, event);
}
