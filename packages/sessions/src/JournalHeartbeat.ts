/** The beat of a running turn: liveness, and a cancel, a steer or an answer asked for from another process (`Journal.ts` re-exports the types). */

import type { AsyncLock } from "@agent-harness/core/Async";
import { RequestEventKind, type SessionRequest, requestTakenOptions } from "./records/Request";
import { type SessionTurn, sessionTurnStateHeld } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type JournalState, isAbort } from "./JournalState";
import type { WakeupEvent } from "./Wakeups";

/** Wait `seconds`, or until `signal` aborts. */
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
  /** A cancel asked for from another process: handed here once, with its reason. */
  readonly onCancel?: ((reason: string) => unknown) | null;
  /** A steer sent from anywhere: handed to the loop once. */
  readonly onSteer?: ((request: SessionRequest) => unknown) | null;
  /** An answer given from anywhere to an ask this turn holds: true when a hold took it. */
  readonly onAnswer?: ((request: SessionRequest) => boolean) | null;
};

export type StartHeartbeatOptions = HeartbeatHooks & {
  /** How often the check looks for a cancel, a steer or an answer. */
  readonly poll?: number;
  /** A poke (`Wakeups.ts`) makes the check look now. */
  readonly wake?: WakeupEvent | null;
};

/**
 * Beat while the loop runs: a turn that is working on something that emits nothing (a long tool call, a slow model) is
 * still alive, and a sweeper must be able to tell it from a turn whose process is gone. It shares the journal's unit of work,
 * its lock and its state: a beat takes its turn with the events' writes.
 */
export class JournalHeartbeat {
  private beat: Promise<void> | null = null;
  private beatStop: AbortController | null = null;
  private cancelSent = false;
  // The steers already handed to the loop: each goes once.
  private readonly steered = new Set<string>();

  constructor(
    private readonly uow: ISessionUnitOfWork,
    private readonly lock: AsyncLock,
    private readonly state: JournalState,
    private readonly turn: SessionTurn,
    private readonly sessionId: string,
  ) {}

  /**
   * The same check, every `poll` seconds, looks for a cancel that was asked for from another process, and hands its reason
   * to `onCancel` once; the beat itself is written every `every` seconds. `wake`, when set (a poke: `Wakeups.ts`), makes the
   * check look now.
   */
  start(every: number, now: () => Date, options: StartHeartbeatOptions = {}): void {
    if (every > 0 && this.beat === null) {
      const stop = new AbortController();
      this.beatStop = stop;
      this.beat = this.beating(every, now, options, Math.min(every, options.poll ?? 2.0), stop.signal);
    }
  }

  /**
   * Stop beating, after a beat that is in the middle of its write, so the unit of work is free again. The beat is stopped
   * only while this holds the lock: a stop that landed inside its commit would leave the session in `prepared`, and every
   * later statement of the turn (its close) refused.
   */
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
    // Its end, whatever it was: never this caller's error.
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

  /**
   * One beat: if a sweeper closed the turn meanwhile, learn it (the next event is refused); if a cancel was asked for, hand
   * it to `onCancel` (once); and, when `write`, move the clock on.
   */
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
        if (onSteer !== null) {
          // A steer sent from anywhere: handed to the loop once, and applied at its next boundary; marked taken first
          // (`TAKEN_BY`), so a withdraw after this commits is refused instead of losing to the loop.
          for (const request of await uow.requests.steers(this.sessionId)) {
            if (!this.steered.has(request.id)) {
              request.options = requestTakenOptions(request, turnId);
              // one conditional write: a steer withdrawn since it was read is not taken
              if (await uow.requests.saveWhileQueued(request)) {
                taking.push(request);
              }
            }
          }
        }
        if (onAnswer !== null) {
          // An answer given from anywhere, to an ask this turn holds: taken once.
          for (const request of await uow.requests.answers(this.sessionId)) {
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
          // the liveness columns only: a close, a cancel mark or a resolve that committed since the read stands
          await uow.turns.touch(turnId, at);
        }
        // Ends the read too, so the turn does not sit in an open transaction.
        await uow.commit();
        for (const request of taking) {
          // Taken, on record: now the loop has them.
          this.steered.add(request.id);
          if (onSteer !== null) {
            onSteer(request);
          }
        }
      } catch (error) {
        if (isAbort(error)) {
          await uow.rollback();
          throw error;
        }
        // A beat that fails is a beat missed: the loop is not the heartbeat's to stop.
        console.warn(`the heartbeat of turn ${turnId} failed`, error);
        await uow.rollback();
      }
    });
  }
}
