/** The retry loop every binding shares: retryable errors again, with backoff, through the `Clock`. */

import type { Clock } from "../Clock";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { announceRetry } from "../generation/Call";
import { aiCallError, isAiCallError } from "../generation/Result";

/**
 * The wait before retrying `attempt` (from 0), announced to the call being driven, through the `Clock`. Backoff doubles
 * from `baseDelay`, capped at `maxDelay`.
 */
export async function pause(
  clock: Clock,
  attempt: number,
  error: AiCallError,
  options: { readonly baseDelay?: number; readonly maxDelay?: number } = {},
): Promise<void> {
  const delay = Math.min((options.baseDelay ?? 0.5) * 2 ** attempt, options.maxDelay ?? 8.0);
  await announceRetry({ attempt: attempt + 1, delay, error });
  await clock.sleep(delay);
}

/**
 * Call until a value, a non-retryable error, or `attempts` run out; the last error is returned.
 *
 * Backoff doubles from `baseDelay`, capped at `maxDelay`, and waits through `clock.sleep`, so a test with a
 * `ManualClock` retries instantly and can read the waits back.
 */
export async function withRetry<T>(
  call: () => Promise<T | AiCallError>,
  options: {
    readonly clock: Clock;
    readonly attempts?: number;
    readonly baseDelay?: number;
    readonly maxDelay?: number;
  },
): Promise<T | AiCallError> {
  const attempts = options.attempts ?? 3;
  let result: T | AiCallError | undefined;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    result = await call();
    if (!isAiCallError(result) || !result.retryable || attempt === attempts - 1) {
      return result;
    }
    await pause(options.clock, attempt, result, options);
  }
  if (result === undefined) {
    throw new Error("attempts must be at least 1");
  }
  return result;
}

/**
 * Where one attempt at a stream is: `opening` (nothing delivered yet, so a failure can be retried), `streaming` (an event
 * was delivered, so a retry would deliver it twice), or `failed` (it ended with an error, which `afterFailure` judges).
 */
const AttemptPhaseKind = { Opening: "opening", Streaming: "streaming", Failed: "failed" } as const;
type AttemptPhase =
  | { readonly kind: typeof AttemptPhaseKind.Opening }
  | { readonly kind: typeof AttemptPhaseKind.Streaming }
  | { readonly kind: typeof AttemptPhaseKind.Failed; readonly error: AiCallError; readonly delivered: boolean };

/** What a failed attempt leads to: another attempt, or the failure as the stream's last event. */
const AttemptNext = { Retry: "retry", Deliver: "deliver" } as const;

function afterFailure(phase: Extract<AttemptPhase, { readonly kind: typeof AttemptPhaseKind.Failed }>, last: boolean): typeof AttemptNext[keyof typeof AttemptNext] {
  return phase.delivered || !phase.error.retryable || last ? AttemptNext.Deliver : AttemptNext.Retry;
}

/**
 * A stream, opened again when it fails before its first event and the error is retryable. After an event was delivered a
 * retry would deliver it twice, so the failure is the stream's last event. Waits through `clock`, like `withRetry`.
 * `attempts` below 1 is an error event (a stream always ends with its value or its error, never with silence).
 */
export async function* streamWithRetry<T>(
  open: () => AsyncGenerator<T | AiCallError>,
  options: { readonly clock: Clock; readonly attempts: number },
): AsyncGenerator<T | AiCallError> {
  if (options.attempts < 1) {
    yield aiCallError({
      kind: AiCallErrorKind.Request,
      code: AiErrorCode.InvalidRequest,
      message: `a stream needs at least 1 attempt, not ${options.attempts}`,
      retryable: false,
    });
    return;
  }
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    let phase: AttemptPhase = { kind: AttemptPhaseKind.Opening };
    for await (const event of open()) {
      if (isAiCallError(event)) {
        phase = { kind: AttemptPhaseKind.Failed, error: event, delivered: phase.kind === AttemptPhaseKind.Streaming };
        break;
      }
      phase = { kind: AttemptPhaseKind.Streaming };
      yield event;
    }
    if (phase.kind !== AttemptPhaseKind.Failed) {
      return;
    }
    if (afterFailure(phase, attempt === options.attempts - 1) === AttemptNext.Deliver) {
      yield phase.error;
      return;
    }
    await pause(options.clock, attempt, phase.error);
  }
}
