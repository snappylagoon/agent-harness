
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
export const DRAIN_REASON = "host_draining";

export type HostDrainInput = {
  readonly caller: AiCaller;
  readonly timeoutSeconds?: number;
  readonly cancelAfterTimeout?: boolean;
  readonly restart?: boolean;
  readonly pendingSwap?: string;
};

export type HostDrainOutput = {
  readonly draining: true;
  readonly turnsEnded: number;
  readonly turnsWaiting: number;
  readonly turnsCancelled: number;
  readonly subagentsCancelled: number;
  /** @deprecated Use subagentsCancelled. */
  readonly delegatesCancelled: number;
  readonly jobsCancelled: number;
  readonly turnsRunning: number;
  readonly timedOut: boolean;
  readonly restarting: boolean;
  readonly errors: readonly string[];
};

export type DrainTiming = { now(): number; sleep(ms: number): Promise<void> };

export const realTiming: DrainTiming = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

export type DrainHost = Pick<IHost, "tenant" | "kernel" | "seams" | "withEnv" | "cancelTurn" | "cancelJob" | "bus" | "closeAllTerminals">;

export class DrainGate {
  private run: Promise<HostDrainOutput> | null = null;

  get draining(): boolean {
    return this.run !== null;
  }

  assertOpen(door: string): void {
    if (this.run !== null) {
      throw new SessionRefused(AiErrorCode.ShuttingDown, `the host is draining: ${door} is refused`);
    }
  }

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
  let subagentsCancelled = 0;
  let jobsCancelled = 0;
  const cancel = input.cancelAfterTimeout !== false;
  if (timedOut && cancel) {
    for (const turn of left) {
      try {
        await host.cancelTurn({ caller: input.caller, sessionId: turn.sessionId, turnId: turn.id, reason: DRAIN_REASON });
        if (turn.parentTurnId === null) {
          turnsCancelled += 1;
        } else {
          subagentsCancelled += 1;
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
    subagentsCancelled,
    delegatesCancelled: subagentsCancelled,
    jobsCancelled,
    turnsRunning: stillRunning,
    timedOut,
    restarting,
    errors,
  };
}
