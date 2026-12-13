import { assertNever } from "@agent-harness/core";
import type { AiEmitter } from "../events/Emitter";
import { AiAgentEventKind, AiHookCompletedEvent, AiHookFailedEvent, AiHookStartedEvent } from "../events/Kinds";
import type { HookRecord, HookRecorder } from "./Dispatcher";

/**
 * The recorder of a turn: each invocation becomes the turn's own `hook.started`, `hook.completed` or `hook.failed` event,
 * numbered and delivered like any other (they are `observe`: the trace and the feed carry them, nothing commits them).
 */
export function hookRecorderFor(emitter: AiEmitter): HookRecorder {
  return async (record: HookRecord): Promise<void> => {
    switch (record.kind) {
      case AiAgentEventKind.HookStarted:
        await emitter.emit(AiHookStartedEvent, { hookId: record.hookId, hookEvent: record.event, hookKind: record.hookKind });
        return;
      case AiAgentEventKind.HookCompleted:
        await emitter.emit(AiHookCompletedEvent, {
          hookId: record.hookId,
          hookEvent: record.event,
          hookKind: record.hookKind,
          decision: record.decision,
          elapsedMs: record.elapsedMs,
        });
        return;
      case AiAgentEventKind.HookFailed:
        await emitter.emit(AiHookFailedEvent, {
          hookId: record.hookId,
          hookEvent: record.event,
          hookKind: record.hookKind,
          error: record.error,
          timedOut: record.timedOut,
          blocked: record.blocked,
          elapsedMs: record.elapsedMs,
        });
        return;
      default:
        return assertNever(record, "hook record");
    }
  };
}
