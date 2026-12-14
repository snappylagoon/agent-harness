/**
 * `host.drain` (docs/SELF_EDIT.md, "Drain and restart"): get the host ready to stop. New turns are refused (`shutting_down`), the turns
 * running are let end or reach a wait, and after the timeout the rest are cancelled (`turn.cancelled`), with the delegates and jobs.
 *
 * `DrainGate` holds the state: the draining flag (read by the doors that start a turn, and by the server) and the one run, so a second call
 * while draining answers with the first call's outcome.
 */

import type { AiCaller } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { sessionTurnStateWaiting } from "@agent-harness/sessions";
import { SessionForbidden, SessionRefused } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";
import { isOperator } from "./Admin";
import { publishHostEvent } from "./Changes";

export const DEFAULT_DRAIN_SECONDS = 30;
const POLL_MS = 250;
const MAX_ROWS = 1000;
/** The reason of the turns and jobs a drain cancels. */
export const DRAIN_REASON = "host_draining";

export type HostDrainInput = {
  readonly caller: AiCaller;
  /** How long running turns may take to end or wait: 30 when left out. */
  readonly timeoutSeconds?: number;
  /** Cancel what is still running when the time is up (true when left out). */
  readonly cancelAfterTimeout?: boolean;
  /** The host is about to be replaced: publish `host.restarting` first (false when left out). */
  readonly restart?: boolean;
  /** The swap the restart belongs to, told in `host.restarting`. */
  readonly pendingSwap?: string;
};

export type HostDrainOutput = {
  readonly draining: true;
  /** Turns that were running when the drain began and ended or waited by themselves. */
  readonly turnsEnded: number;
  /** Turns holding for a person or a tool when the drain ended: they resume after the restart. */
  readonly turnsWaiting: number;
  readonly turnsCancelled: number;
  readonly delegatesCancelled: number;
  readonly jobsCancelled: number;
  /** Turns still running (the cancel was off, or failed). */
  readonly turnsRunning: number;
  readonly timedOut: boolean;
  readonly restarting: boolean;
  readonly errors: readonly string[];
};

/** The time the drain reads: tests give a fake one. */
export type DrainTiming = { now(): number; sleep(ms: number): Promise<void> };

export const realTiming: DrainTiming = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

export type DrainHost = Pick<IHost, "tenant" | "kernel" | "withEnv" | "cancelTurn" | "cancelJob" | "bus" | "closeAllTerminals">;

export class DrainGate {
  private run: Promise<HostDrainOutput> | null = null;

  get draining(): boolean {
    return this.run !== null;
  }

  /** The door of everything that starts a turn. */
  assertOpen(door: string): void {
    if (this.run !== null) {
      throw new SessionRefused(AiErrorCode.ShuttingDown, `the host is draining: ${door} is refused`);
    }
  }

  /** The first call starts `work`; any other, while draining or after, gets its outcome. */
  begin(work: () => Promise<HostDrainOutput>): Promise<HostDrainOutput> {
    this.run ??= work();
    return this.run;
  }
}

export async function hostDrain(host: DrainHost, gate: DrainGate, timing: DrainTiming, input: HostDrainInput): Promise<HostDrainOutput> {
  if (!isOperator(host, input.caller)) {
    throw new SessionForbidden("session_forbidden", "this action is for an operator of the host");
  }
  return await gate.begin(() => drainRun(host, timing, input));
}

async function drainRun(host: DrainHost, timing: DrainTiming, input: HostDrainInput): Promise<HostDrainOutput> {
  const restarting = input.restart === true;
  const errors: string[] = [];
  if (restarting) {
    // published (and stored) before anything stops, so a client waiting for the new host hears it first
    const data = { reason: "restart", ...(input.pendingSwap === undefined ? {} : { pending_swap: input.pendingSwap }) };
    await publishHostEvent(host, EventType.HostRestarting, null, data);
  }
  const running = async () => await host.withEnv((env) => env.uow.turns.stale(new Date(8.64e15), { limit: MAX_ROWS }));
  const started = await running();
  const deadline = timing.now() + (input.timeoutSeconds ?? DEFAULT_DRAIN_SECONDS) * 1000;
  let left = started;
  while (left.length > 0 && timing.now() < deadline) {
    await timing.sleep(Math.min(POLL_MS, Math.max(1, deadline - timing.now())));
    left = await running();
  }
  const timedOut = left.length > 0;
  let turnsCancelled = 0;
  let delegatesCancelled = 0;
  let jobsCancelled = 0;
  const cancel = input.cancelAfterTimeout !== false;
  if (timedOut && cancel) {
    for (const turn of left) {
      try {
        await host.cancelTurn({ caller: input.caller, sessionId: turn.sessionId, turnId: turn.id, reason: DRAIN_REASON });
        if (turn.parentTurnId === null) {
          turnsCancelled += 1;
        } else {
          delegatesCancelled += 1;
        }
      } catch (error) {
        errors.push(`turn ${turn.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  if (cancel) {
    for (const job of await host.withEnv((env) => env.uow.jobs.running({ limit: MAX_ROWS }))) {
      try {
        if ((await host.cancelJob({ caller: input.caller, jobId: job.id })).canceled) {
          jobsCancelled += 1;
        }
      } catch (error) {
        errors.push(`job ${job.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  if (cancel) {
    // a terminal does not survive the restart: its shell tree is killed and its clients are told in the terminal itself
    try {
      await host.closeAllTerminals("the host is restarting: this terminal is closed");
    } catch (error) {
      errors.push(`terminals: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const active = await host.withEnv((env) => env.uow.turns.activeByState({}));
  let waiting = 0;
  for (const [state, count] of active) {
    waiting += sessionTurnStateWaiting(state) ? count : 0;
  }
  const stillRunning = timedOut && !cancel ? left.length : 0;
  return {
    draining: true,
    turnsEnded: Math.max(0, started.length - left.length),
    turnsWaiting: waiting,
    turnsCancelled,
    delegatesCancelled,
    jobsCancelled,
    turnsRunning: stillRunning,
    timedOut,
    restarting,
    errors,
  };
}
