
import { RequestOriginKind, requestOriginOf } from "./records/TrustedOrigin";
import { messageInputTokens } from "@agent-harness/core/PromptTokens";
import type { AsyncLock } from "@agent-harness/core/Async";
import { RequestEventKind, type SessionRequest, requestHasUnresolvedAttempt, requestTakenOptions } from "./records/Request";
import { type SessionTurn, sessionTurnStateHeld } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type JournalState, isAbort } from "./JournalState";
import type { WakeupEvent } from "./Wakeups";

async function sleepUntil(seconds: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, seconds * 1000);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export type HeartbeatHooks = {
  readonly onCancel?: ((reason: string) => unknown) | null;
  readonly resultBudget?: () => Promise<number>;
  readonly onSteer?: ((request: SessionRequest) => unknown) | null;
  readonly onAnswer?: ((request: SessionRequest) => boolean) | null;
};

export type StartHeartbeatOptions = HeartbeatHooks & {
  readonly poll?: number;
  readonly wake?: WakeupEvent | null;
};

export class JournalHeartbeat {
  private beat: Promise<void> | null = null;
  private beatStop: AbortController | null = null;
  private cancelSent = false;
  private deliveredResultTokens = 0;
  private readonly steered = new Set<string>();

  constructor(
    private readonly uow: ISessionUnitOfWork,
    private readonly lock: AsyncLock,
    private readonly state: JournalState,
    private readonly turn: SessionTurn,
    private readonly sessionId: string,
    private readonly drain: () => Promise<void> = async () => undefined,
  ) {}

  start(every: number, now: () => Date, options: StartHeartbeatOptions = {}): void {
    if (every > 0 && this.beat === null) {
      const stop = new AbortController();
      this.beatStop = stop;
      this.beat = this.beating(every, now, options, Math.min(every, options.poll ?? 2.0), stop.signal);
    }
  }

  async stop(): Promise<void> {
    const beat = this.beat;
    const stop = this.beatStop;
    this.beat = null;
    this.beatStop = null;
    if (beat === null || stop === null) {
      return;
    }
    await this.lock.run(async () => {
      stop.abort();
    });
    await beat.catch(() => undefined);
  }

  private async beating(
    every: number,
    now: () => Date,
    hooks: StartHeartbeatOptions,
    tick: number,
    signal: AbortSignal,
  ): Promise<void> {
    let lastWrite = now();
    while (!signal.aborted) {
      if (hooks.wake === undefined || hooks.wake === null) {
        await sleepUntil(tick, signal);
      } else {
        await hooks.wake.wait(tick, signal);
        hooks.wake.clear();
      }
      if (signal.aborted) {
        return;
      }
      const due = (now().getTime() - lastWrite.getTime()) / 1000 >= every;
      await this.pulse(now(), { ...hooks, write: due, signal });
      if (due) {
        lastWrite = now();
      }
    }
  }

  async pulse(at: Date, options: HeartbeatHooks & { readonly write?: boolean; readonly signal?: AbortSignal } = {}): Promise<void> {
    const { onCancel = null, onSteer = null, onAnswer = null, write = true, signal } = options;
    const { uow, state } = this;
    const turnId = this.turn.id;
    await this.lock.run(async () => {
      const taking: SessionRequest[] = [];
      if (signal?.aborted === true || state.hasFailed || state.abandoned) {
        return;
      }
      try {
        await this.drain();
        const live = await uow.turns.liveness(turnId);
        if (live !== null && !sessionTurnStateHeld(live.state)) {
          state.abandoned = true;
          await uow.rollback();
          return;
        }
        if (live !== null && live.cancelReason !== null && !this.cancelSent && onCancel !== null) {
          this.cancelSent = true;
          onCancel(live.cancelReason);
        }
        let acceptedTokens = 0;
        if (onSteer !== null) {
          let remaining: number | undefined;
          for (const request of await uow.requests.steers(this.sessionId)) {
            if (requestHasUnresolvedAttempt(request)) {
              continue;
            }
            if (!this.steered.has(request.id)) {
              let tokens = 0;
              if (options.resultBudget && requestOriginOf(request.options)?.kind === RequestOriginKind.AssignmentResult) {
                remaining ??= (await options.resultBudget()) - this.deliveredResultTokens;
                if (remaining <= acceptedTokens) continue;
                tokens = messageInputTokens(request.content);
                if (acceptedTokens + tokens > remaining) {
                  remaining = 0;
                  continue;
                }
              }
              request.options = requestTakenOptions(request, turnId);
              if (await uow.requests.saveWhileQueued(request)) {
                taking.push(request);
                acceptedTokens += tokens;
              }
            }
          }
        }
        if (onAnswer !== null) {
          for (const request of await uow.requests.answers(this.sessionId)) {
            if (requestHasUnresolvedAttempt(request)) {
              continue;
            }
            if (request.options["turn_id"] === turnId && onAnswer(request)) {
              request.appliedToTurnId = turnId;
              request.appliedAt = at;
              await uow.requests.move(request, RequestEventKind.Apply);
            }
          }
        }
        if (write) {
          state.lastEventAt = at;
          this.turn.lastEventAt = at;
          await uow.turns.touch(turnId, at);
        }
        await uow.commit();
        this.deliveredResultTokens += acceptedTokens;
        for (const request of taking) {
          this.steered.add(request.id);
          onSteer?.(request);
        }
      } catch (error) {
        if (isAbort(error)) {
          await uow.rollback();
          throw error;
        }
        console.warn(`the heartbeat of turn ${turnId} failed`, error);
        await uow.rollback();
      }
    });
  }
}
