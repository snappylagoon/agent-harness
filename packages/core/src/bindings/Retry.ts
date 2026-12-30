
import type { Clock } from "../Clock";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { announceRetry } from "../generation/Call";
import { aiCallError, isAiCallError } from "../generation/Result";

function canceled(previous?: AiCallError): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, message: "the retry wait was canceled", retryable: false,
    partial: previous?.partial, ...(previous?.providerStopReason === undefined ? {} : { providerStopReason: previous.providerStopReason }) });
}

export async function pause(
  clock: Clock,
  attempt: number,
  error: AiCallError,
  options: { readonly baseDelay?: number; readonly maxDelay?: number; readonly signal?: AbortSignal } = {},
): Promise<boolean> {
  if (options.signal?.aborted) return false;
  const backoff = Math.min((options.baseDelay ?? 0.5) * 2 ** attempt, options.maxDelay ?? 8.0);
  // The backoff cap never shortens a provider's minimum wait.
  const delay = Math.max(backoff, (error.retryAfterMs ?? 0) / 1000);
  let abort = (): void => {};
  const aborted = new Promise<false>(resolve => {
    abort = () => resolve(false);
    options.signal?.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([aborted, (async () => {
      await announceRetry({ attempt: attempt + 1, delay, error });
      if (options.signal?.aborted) return false;
      await clock.sleep(delay, options.signal);
      return !options.signal?.aborted;
    })()]);
  } catch (error) {
    if (options.signal?.aborted) return false;
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
  }
}

export async function withRetry<T>(
  call: () => Promise<T | AiCallError>,
  options: {
    readonly clock: Clock;
    readonly attempts?: number;
    readonly baseDelay?: number;
    readonly maxDelay?: number;
    readonly signal?: AbortSignal;
  },
): Promise<T | AiCallError> {
  const attempts = options.attempts ?? 3;
  let result: T | AiCallError | undefined;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (options.signal?.aborted) return canceled(isAiCallError(result) ? result : undefined);
    result = await call();
    if (!isAiCallError(result) || !result.retryable || attempt === attempts - 1) {
      return result;
    }
    if (!await pause(options.clock, attempt, result, options)) return canceled(result);
  }
  if (result === undefined) {
    throw new Error("attempts must be at least 1");
  }
  return result;
}

const AttemptPhaseKind = { Opening: "opening", Streaming: "streaming", Failed: "failed" } as const;
type AttemptPhase =
  | { readonly kind: typeof AttemptPhaseKind.Opening }
  | { readonly kind: typeof AttemptPhaseKind.Streaming }
  | { readonly kind: typeof AttemptPhaseKind.Failed; readonly error: AiCallError; readonly delivered: boolean };

const AttemptNext = { Retry: "retry", Deliver: "deliver" } as const;

function afterFailure(phase: Extract<AttemptPhase, { readonly kind: typeof AttemptPhaseKind.Failed }>, last: boolean): typeof AttemptNext[keyof typeof AttemptNext] {
  return phase.delivered || !phase.error.retryable || last ? AttemptNext.Deliver : AttemptNext.Retry;
}

export async function* streamWithRetry<T>(
  open: () => AsyncGenerator<T | AiCallError>,
  options: { readonly clock: Clock; readonly attempts: number; readonly signal?: AbortSignal; readonly hasOutput?: () => boolean },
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
  let previous: AiCallError | undefined;
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    if (options.signal?.aborted) { yield canceled(previous); return; }
    let phase: AttemptPhase = { kind: AttemptPhaseKind.Opening };
    for await (const event of open()) {
      if (isAiCallError(event)) {
        phase = { kind: AttemptPhaseKind.Failed, error: event, delivered: phase.kind === AttemptPhaseKind.Streaming || options.hasOutput?.() === true };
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
    previous = phase.error;
    if (!await pause(options.clock, attempt, phase.error, options)) { yield canceled(phase.error); return; }
  }
}
