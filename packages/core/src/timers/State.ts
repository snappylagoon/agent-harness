import type { PluginReactionAccess } from "../plugin-data/Reactions";
import { type TimerSchedule, TimerScheduleKind, nextDue } from "./Schedule";

export const TimerState = { Active: "active", Paused: "paused", Done: "done", Canceled: "canceled", Failed: "failed" } as const;
export type TimerState = (typeof TimerState)[keyof typeof TimerState];

export const TimerEventKind = { Due: "due", Pause: "pause", Resume: "resume", Cancel: "cancel", Delivered: "delivered", Refused: "refused" } as const;
export type TimerEventKind = (typeof TimerEventKind)[keyof typeof TimerEventKind];

/** What was asked: who, when, what to say and what the woken turn may do. */
type TimerPlan = {
  readonly id: string;
  readonly tenant: string;
  readonly sessionId: string;
  readonly name: string;
  readonly schedule: TimerSchedule;
  /** The message of each woken turn; the host adds the reference of the firing. */
  readonly template: string;
  /** The exact tool list of the woken turn. */
  readonly tools: readonly string[];
  readonly access: PluginReactionAccess;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Where the timer is: its state and the next time (null once it can no longer fire). */
type TimerProgress = {
  readonly state: TimerState;
  readonly nextDueAt: Date | null;
  readonly fireCount: number;
  readonly failures: number;
};

/** What the last firings left behind: when it last fired, and the last refusal or the reason it closed. */
type TimerLast = {
  readonly lastFiredAt: Date | null;
  readonly error: string | null;
};

export type Timer = TimerPlan & TimerProgress & TimerLast;

export type TimerEvent =
  | { readonly kind: typeof TimerEventKind.Due; readonly now: Date }
  | { readonly kind: typeof TimerEventKind.Pause; readonly now: Date }
  | { readonly kind: typeof TimerEventKind.Resume; readonly now: Date }
  | { readonly kind: typeof TimerEventKind.Cancel; readonly now: Date }
  | { readonly kind: typeof TimerEventKind.Delivered; readonly now: Date }
  | { readonly kind: typeof TimerEventKind.Refused; readonly now: Date; readonly error: string };

export type TimerOptions = {
  /** An `at` timer overdue by more than this is closed `done` with the error `missed` and does not fire. */
  readonly graceSeconds: number;
  /** Refusals in a row that fail the timer. */
  readonly maxFailures: number;
};

export const DEFAULT_TIMER_OPTIONS: TimerOptions = { graceSeconds: 3600, maxFailures: 3 };
export const MISSED = "missed";

export type TimerStep = {
  readonly timer: Timer;
  /** A wake to start now, for the `due_at` shown; its idempotency key is `timer:<id>:<due_at ISO>`. */
  readonly wake: { readonly dueAt: Date } | null;
};

export function timerTerminal(state: TimerState): boolean {
  return state === TimerState.Done || state === TimerState.Canceled || state === TimerState.Failed;
}

export function wakeKey(timer: Pick<Timer, "id">, dueAt: Date): string {
  return `timer:${timer.id}:${dueAt.toISOString()}`;
}

/**
 * The one function that moves a timer. An event that does not apply to the state (a terminal timer, a pause of a paused timer, a due time that is not
 * here yet) changes nothing and starts no wake.
 */
export function stepTimer(timer: Timer, event: TimerEvent, options: TimerOptions = DEFAULT_TIMER_OPTIONS): TimerStep {
  const same: TimerStep = { timer, wake: null };
  if (timerTerminal(timer.state)) {
    return same;
  }
  const touched = (change: Partial<Timer>): Timer => ({ ...timer, ...change, updatedAt: event.now });
  switch (event.kind) {
    case TimerEventKind.Pause:
      return timer.state === TimerState.Active ? { timer: touched({ state: TimerState.Paused }), wake: null } : same;
    case TimerEventKind.Resume:
      return timer.state === TimerState.Paused ? { timer: touched({ state: TimerState.Active, nextDueAt: nextDue(timer.schedule, event.now) }), wake: null } : same;
    case TimerEventKind.Cancel:
      return { timer: touched({ state: TimerState.Canceled, nextDueAt: null }), wake: null };
    case TimerEventKind.Delivered:
      return timer.failures === 0 ? same : { timer: touched({ failures: 0, error: null }), wake: null };
    case TimerEventKind.Refused: {
      const failures = timer.failures + 1;
      return failures >= options.maxFailures
        ? { timer: touched({ state: TimerState.Failed, nextDueAt: null, failures, error: event.error }), wake: null }
        : { timer: touched({ failures, error: event.error }), wake: null };
    }
    case TimerEventKind.Due: {
      if (timer.state !== TimerState.Active || timer.nextDueAt === null || timer.nextDueAt.getTime() > event.now.getTime()) {
        return same;
      }
      const dueAt = timer.nextDueAt;
      const late = (event.now.getTime() - dueAt.getTime()) / 1000;
      if (timer.schedule.kind === TimerScheduleKind.At) {
        return late > options.graceSeconds
          ? { timer: touched({ state: TimerState.Done, nextDueAt: null, error: MISSED }), wake: null }
          : { timer: touched({ state: TimerState.Done, nextDueAt: null, lastFiredAt: event.now, fireCount: timer.fireCount + 1 }), wake: { dueAt } };
      }
      return { timer: touched({ nextDueAt: nextDue(timer.schedule, event.now), lastFiredAt: event.now, fireCount: timer.fireCount + 1 }), wake: { dueAt } };
    }
  }
}
