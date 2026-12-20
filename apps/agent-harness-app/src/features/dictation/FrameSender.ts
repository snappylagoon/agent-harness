import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SPEECH_BACKPRESSURE_RETRY_MS, SPEECH_MAX_CLIENT_BUFFERED_FRAMES } from "@agent-harness/core/Speech";

import type { DictationTimers } from "./DictationController";

export const AUDIO_CALL_WINDOW = 2;

const SenderPhase = { Flowing: "flowing", Backoff: "backoff", Waiting: "waiting", Failed: "failed", Closed: "closed" } as const;
type SenderPhase = (typeof SenderPhase)[keyof typeof SenderPhase];

export const FrameSenderFailureKind = { Host: "host", BufferFull: "buffer_full" } as const;
export type FrameSenderFailure =
  | { kind: typeof FrameSenderFailureKind.Host; code: string | null }
  | { kind: typeof FrameSenderFailureKind.BufferFull };

export interface FrameSender {
  push(frame: Int16Array): void;
  drained(): Promise<void>;
  close(): void;
  readonly pending: number;
}

export interface FrameSenderDeps {
  send(seq: number, frame: Int16Array): Promise<unknown>;
  timers: DictationTimers;
  onFailure(failure: FrameSenderFailure): void;
}

const codeOf = (caught: unknown): string | null => {
  const code = (caught as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export function createFrameSender(deps: FrameSenderDeps): FrameSender {
  let phase: SenderPhase = SenderPhase.Flowing;
  let queue: Int16Array[] = [];
  const inFlight = new Map<number, Int16Array>();
  const returned = new Map<number, Int16Array>();
  let nextSeq = 0;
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

