import { type AiCaller, newId, type PluginReactionAccess, type Timer, type TimerOptions, type TimerSchedule, TimerEventKind, TimerState, DEFAULT_TIMER_OPTIONS, nextDue, scheduleProblem, stepTimer, wakeKey } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { type SessionEnv, loadSession } from "./Support";

export const DEFAULT_MAX_TIMERS_PER_SESSION = 20;
export const MAX_TEMPLATE_CHARS = 4000;

export type CreateTimerInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly name: string;
  readonly schedule: TimerSchedule;
  /** The message of each woken turn. */
  readonly template: string;
  /** The exact tool list of the woken turn. */
  readonly tools: readonly string[];
  readonly access: PluginReactionAccess;
  readonly maxPerSession?: number;
};

export type CreateTimerOutput = {
  readonly timer: Timer;
  /** What the person approves by creating the timer: the woken turn never asks, and offers only these tools. */
  readonly approval: { readonly tools: readonly string[]; readonly access: PluginReactionAccess };
};

export async function createTimer(env: SessionEnv, input: CreateTimerInput): Promise<CreateTimerOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  const name = input.name.trim();
  if (name === "") {
    throw new SessionRefused("invalid_input", "a timer needs a name");
  }
  if (input.template.trim() === "" || input.template.length > MAX_TEMPLATE_CHARS) {
    throw new SessionRefused("invalid_input", `the template is the message of each wake: 1 to ${MAX_TEMPLATE_CHARS} characters`);
  }
  const problem = scheduleProblem(input.schedule);
  if (problem !== null) {
    throw new SessionRefused("invalid_input", problem);
  }
  const now = env.clock.now();
  const first = nextDue(input.schedule, now);
  if (first === null) {
    throw new SessionRefused("invalid_input", "the schedule has no time after now");
  }
  const limit = input.maxPerSession ?? DEFAULT_MAX_TIMERS_PER_SESSION;
  if ((await env.uow.timers.countOpen(session.tenant, session.id)) >= limit) {
    throw new SessionRefused("limit_reached", `this session has ${limit} timers that are active or paused: cancel one first`);
  }
  const timer: Timer = {
    id: newId(), tenant: session.tenant, sessionId: session.id, name, schedule: input.schedule, template: input.template, tools: [...input.tools], access: input.access,
    state: TimerState.Active, nextDueAt: first, lastFiredAt: null, fireCount: 0, failures: 0, error: null, createdBy: input.caller.id, createdAt: now, updatedAt: now,
  };
  await env.uow.timers.add(timer);
  return { timer, approval: { tools: timer.tools, access: timer.access } };
}

export type ListTimersInput = { readonly caller: AiCaller; readonly sessionId: string; readonly state?: TimerState };

export async function listTimers(env: SessionEnv, input: ListTimersInput): Promise<readonly Timer[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return await env.uow.timers.list(session.tenant, { sessionId: session.id, ...(input.state === undefined ? {} : { state: input.state }) });
}

async function timerOf(env: SessionEnv, caller: AiCaller, timerId: string, action: SessionAction): Promise<Timer> {
  const timer = await env.uow.timers.get(timerId);
  if (timer === null) {
    throw new SessionNotFound("timer_not_found", `no timer ${timerId}`);
  }
  await loadSession(env, timer.sessionId, caller, { action });
  return timer;
}

export async function getTimer(env: SessionEnv, input: { readonly caller: AiCaller; readonly timerId: string }): Promise<Timer> {
  return await timerOf(env, input.caller, input.timerId, SessionAction.View);
}

type Change = typeof TimerEventKind.Pause | typeof TimerEventKind.Resume | typeof TimerEventKind.Cancel;

async function change(env: SessionEnv, input: { readonly caller: AiCaller; readonly timerId: string }, kind: Change): Promise<Timer> {
  const timer = await timerOf(env, input.caller, input.timerId, SessionAction.Run);
  const next = stepTimer(timer, { kind, now: env.clock.now() }).timer;
  if (next === timer) {
    return timer;
  }
  if (!(await env.uow.timers.move(next, { state: timer.state, nextDueAt: timer.nextDueAt }))) {
    return (await env.uow.timers.get(timer.id)) ?? timer;
  }
  return next;
}

export const pauseTimer = (env: SessionEnv, input: { readonly caller: AiCaller; readonly timerId: string }) => change(env, input, TimerEventKind.Pause);
export const resumeTimer = (env: SessionEnv, input: { readonly caller: AiCaller; readonly timerId: string }) => change(env, input, TimerEventKind.Resume);
export const cancelTimer = (env: SessionEnv, input: { readonly caller: AiCaller; readonly timerId: string }) => change(env, input, TimerEventKind.Cancel);

export type TimerWake = {
  readonly timer: Timer;
  readonly dueAt: Date;
  /** The template plus the one line that names the firing. */
  readonly message: string;
  /** `timer:<id>:<due_at>`: the same firing is never started twice. */
  readonly idempotencyKey: string;
};

/** Runs `work` in one unit and commits it (the host's `withEnv`). The pass never holds a unit while it starts a turn. */
export type TimerRunner = <T>(work: (env: SessionEnv) => Promise<T>) => Promise<T>;

export type FireDueOptions = {
  readonly limit?: number;
  readonly timers?: TimerOptions;
  /** Starts the turn. A throw is a refusal: the timer keeps its time and tries again at the next tick, until it fails. */
  readonly wake: (wake: TimerWake) => Promise<void>;
};

export type FireDueOutput = { readonly fired: readonly string[]; readonly refused: readonly string[]; readonly closed: readonly string[] };

export function timerMessage(timer: Timer, dueAt: Date, firedAt: Date): string {
  return `${timer.template}\n\n${JSON.stringify({ timer_id: timer.id, due_at: dueAt.toISOString(), fired_at: firedAt.toISOString(), fire_count: timer.fireCount + 1 })}`;
}

/**
 * One pass of the timers loop, in three kinds of step: read the due timers (one unit), start each wake (no unit open), write each timer's new state (one unit
 * each). The wake goes before the write and carries the key of the firing, so a crash between the two, or a second host, cannot start it twice; the write moves the
 * timer on only if no one else did.
 */
export async function fireDueTimers(run: TimerRunner, options: FireDueOptions): Promise<FireDueOutput> {
  const settings = options.timers ?? DEFAULT_TIMER_OPTIONS;
  const { now, due } = await run(async (env) => {
    const at = env.clock.now();
    return { now: at, due: await env.uow.timers.due(at, options.limit ?? 50) };
  });
  const fired: string[] = [];
  const refused: string[] = [];
  const closed: string[] = [];
  for (const timer of due) {
    const expected = { state: timer.state, nextDueAt: timer.nextDueAt };
    const step = stepTimer(timer, { kind: TimerEventKind.Due, now }, settings);
    if (step.wake === null) {
      if (step.timer !== timer && (await run((env) => env.uow.timers.move(step.timer, expected)))) {
        closed.push(timer.id);
      }
      continue;
    }
    try {
      await options.wake({ timer, dueAt: step.wake.dueAt, message: timerMessage(timer, step.wake.dueAt, now), idempotencyKey: wakeKey(timer, step.wake.dueAt) });
    } catch (error) {
      const failed = stepTimer(timer, { kind: TimerEventKind.Refused, now, error: error instanceof Error ? error.message : String(error) }, settings).timer;
      await run((env) => env.uow.timers.move(failed, expected));
      refused.push(timer.id);
      continue;
    }
    const delivered = stepTimer(step.timer, { kind: TimerEventKind.Delivered, now }, settings).timer;
    if (await run((env) => env.uow.timers.move(delivered, expected))) {
      fired.push(timer.id);
    }
  }
  return { fired, refused, closed };
}
