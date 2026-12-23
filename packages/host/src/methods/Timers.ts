import type { Timer } from "@agent-harness/core";
import { type CreateTimerInput, type CreateTimerOutput, type ListTimersInput, cancelTimer, createTimer, getTimer, listTimers, pauseTimer, resumeTimer } from "@agent-harness/sessions/services";
import { type TurnMethodsHost, guarded } from "./Turns";

type Caller = Pick<CreateTimerInput, "caller">;
export type TimerRef = Caller & { readonly timerId: string };

export const create = (host: TurnMethodsHost, input: CreateTimerInput): Promise<CreateTimerOutput> => guarded(() => host.withEnv((env) => createTimer(env, input)));
export const list = (host: TurnMethodsHost, input: ListTimersInput): Promise<readonly Timer[]> => guarded(() => host.withEnv((env) => listTimers(env, input)));
export const get = (host: TurnMethodsHost, input: TimerRef): Promise<Timer> => guarded(() => host.withEnv((env) => getTimer(env, input)));
export const pause = (host: TurnMethodsHost, input: TimerRef): Promise<Timer> => guarded(() => host.withEnv((env) => pauseTimer(env, input)));
export const resume = (host: TurnMethodsHost, input: TimerRef): Promise<Timer> => guarded(() => host.withEnv((env) => resumeTimer(env, input)));
export const cancel = (host: TurnMethodsHost, input: TimerRef): Promise<Timer> => guarded(() => host.withEnv((env) => cancelTimer(env, input)));
