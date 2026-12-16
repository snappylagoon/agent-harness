// The client half of the `speech.audio` backpressure contract (docs/DICTATION.md, "Backpressure"). The ack of a frame means "the host holds it in its
// queue"; the host refuses a frame past `SPEECH_MAX_QUEUED_FRAMES` with `speech_backpressure`, which is a request to wait, never a failure. This module owns
// the frames not yet accepted: their order, the window of calls in flight, the wait before a resend and the bound of the buffer. Pure but for the
// injected `send` and `timers`; framework-free.
//
// | phase \ event | push | ack | refused (backpressure) | other failure | all results in | retry timer | close |
// |---|---|---|---|---|---|---|---|
// | Flowing | queue, send up to the window | next frames | Backoff (rewind to the lowest refused seq) | Failed (reported once) | . | . | Closed |
// | Backoff | queue | . | rewind lower if needed | a frame behind the rewind point: collateral, else Failed | the unaccepted frames go back in front of the queue, wait | . | Closed |
// | Waiting | queue | . | . | . | . | Flowing, send | Closed |
// | Failed, Closed | dropped | . | . | . | . | . | . |
//
// Frames behind a refused one are refused too (the host takes only the next `seq`), so after a refusal the whole unaccepted run is sent again from the
// lowest refused `seq`: nothing is dropped and nothing is reordered. A frame that was accepted is never sent again.
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_BACKPRESSURE_RETRY_MS, SPEECH_MAX_CLIENT_BUFFERED_FRAMES } from "@agent-harness/core/Speech";

import type { DictationTimers } from "./DictationController";

/** The calls of `speech.audio` that may be in flight at once: a window of the calls only, it says nothing of how much audio the host holds. */
export const AUDIO_CALL_WINDOW = 2;

const SenderPhase = { Flowing: "flowing", Backoff: "backoff", Waiting: "waiting", Failed: "failed", Closed: "closed" } as const;
type SenderPhase = (typeof SenderPhase)[keyof typeof SenderPhase];

/** Why the sender gave up: the host said so (its `code`, or null for a call that failed without one), or the frames the host would not take outgrew the buffer. */
export const FrameSenderFailureKind = { Host: "host", BufferFull: "buffer_full" } as const;
export type FrameSenderFailure =
  | { kind: typeof FrameSenderFailureKind.Host; code: string | null }
  | { kind: typeof FrameSenderFailureKind.BufferFull };

export interface FrameSender {
  /** Add one frame at the end. */
  push(frame: Int16Array): void;
  /** Resolves when every frame pushed so far was accepted by the host (at once when closed or failed). */
  drained(): Promise<void>;
  /** Drop what is not accepted, stop the timer, release the waiters. */
  close(): void;
  /** Frames not yet accepted by the host (the queue and the calls in flight). */
  readonly pending: number;
}

export interface FrameSenderDeps {
  /** One `speech.audio` call; rejects with an error that may carry a string `code`. */
  send(seq: number, frame: Int16Array): Promise<unknown>;
  timers: DictationTimers;
  /** Called once, when the sender gave up. */
  onFailure(failure: FrameSenderFailure): void;
}

const codeOf = (caught: unknown): string | null => {
  const code = (caught as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export function createFrameSender(deps: FrameSenderDeps): FrameSender {
  let phase: SenderPhase = SenderPhase.Flowing;
  let queue: Int16Array[] = [];
  /** Calls in flight, by seq, each with its frame (to send it again after a refusal). */
  const inFlight = new Map<number, Int16Array>();
  /** Frames refused while backing off, by seq: they go back in front of the queue when every call has answered. */
  const returned = new Map<number, Int16Array>();
  let nextSeq = 0;
  /** The lowest refused seq while backing off. */
  let rewindTo: number | null = null;
  let retryTimer: unknown = null;
  let waiters: (() => void)[] = [];

  const idle = (): boolean => queue.length === 0 && inFlight.size === 0 && returned.size === 0;
  const settle = (): void => {
    if (idle() || phase === SenderPhase.Failed || phase === SenderPhase.Closed) for (const wake of waiters.splice(0)) wake();
  };

  function stop(next: typeof SenderPhase.Failed | typeof SenderPhase.Closed): void {
    phase = next;
    queue = [];
    inFlight.clear();
    returned.clear();
    rewindTo = null;
    if (retryTimer !== null) deps.timers.clear(retryTimer);
    retryTimer = null;
    settle();
  }

  function fail(failure: FrameSenderFailure): void {
    if (phase === SenderPhase.Failed || phase === SenderPhase.Closed) return;
    stop(SenderPhase.Failed);
    deps.onFailure(failure);
  }

  function pump(): void {
    while (phase === SenderPhase.Flowing && inFlight.size < AUDIO_CALL_WINDOW && queue.length > 0) {
      const frame = queue.shift() as Int16Array;
      const seq = nextSeq++;
      inFlight.set(seq, frame);
      deps.send(seq, frame).then(() => accepted(seq), (caught: unknown) => refused(seq, caught));
    }
    settle();
  }

  function accepted(seq: number): void {
    if (phase !== SenderPhase.Flowing && phase !== SenderPhase.Backoff) return;
    inFlight.delete(seq);
    pump();
    afterResult();
  }

  function refused(seq: number, caught: unknown): void {
    if (phase !== SenderPhase.Flowing && phase !== SenderPhase.Backoff) return;
    const code = codeOf(caught);
    const behind = rewindTo !== null && seq > rewindTo;
    if (code === AiErrorCode.SpeechBackpressure || (phase === SenderPhase.Backoff && behind)) {
      phase = SenderPhase.Backoff;
      returned.set(seq, inFlight.get(seq) as Int16Array);
      inFlight.delete(seq);
      rewindTo = rewindTo === null ? seq : Math.min(rewindTo, seq);
      afterResult();
      return;
    }
    fail({ kind: FrameSenderFailureKind.Host, code });
  }

  /** Backing off and every call has answered: the frames that were not accepted go back in front of the queue and the resend waits. */
  function afterResult(): void {
    if (phase !== SenderPhase.Backoff || inFlight.size > 0 || rewindTo === null) {
      settle();
      return;
    }
    const again = [...returned.entries()].sort((a, b) => a[0] - b[0]).map(([, frame]) => frame);
    returned.clear();
    queue = [...again, ...queue];
    nextSeq = rewindTo;
    rewindTo = null;
    phase = SenderPhase.Waiting;
    retryTimer = deps.timers.set(() => {
      retryTimer = null;
      if (phase !== SenderPhase.Waiting) return;
      phase = SenderPhase.Flowing;
      pump();
    }, SPEECH_BACKPRESSURE_RETRY_MS);
    settle();
  }

  return {
    push(frame) {
      if (phase === SenderPhase.Failed || phase === SenderPhase.Closed) return;
      queue.push(frame);
      if (queue.length + inFlight.size + returned.size > SPEECH_MAX_CLIENT_BUFFERED_FRAMES) {
        fail({ kind: FrameSenderFailureKind.BufferFull });
        return;
      }
      pump();
    },
    drained: () => (idle() || phase === SenderPhase.Failed || phase === SenderPhase.Closed ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve))),
    close: () => stop(SenderPhase.Closed),
    get pending() {
      return queue.length + inFlight.size + returned.size;
    },
  };
}

