import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, Timestamp } from "../wire/Primitives";
import { verbatim } from "../wire/Verbatim";

const str = z.string();
const NEW = { host: "NEW", hostStatus: "NEW" } as const;

export const TimerState = z.enum(["active", "paused", "done", "canceled", "failed"]);
const Access = z.enum(["read", "write", "delete"]).meta({ description: "The access level the woken turns get; with the tools, the one thing the person approves" });

/** The three schedules; the keys inside are snake_case on the wire and in the host, so the object is kept as written. */
const Schedule = verbatim(
  z.union([
    z.strictObject({ kind: z.literal("at"), at: Timestamp }),
    z.strictObject({ kind: z.literal("every"), every_seconds: z.number().int().min(60), starts_at: Timestamp.optional() }),
    z.strictObject({ kind: z.literal("cron"), expression: str.min(1), timezone: str.optional() }),
  ]),
  "`{ kind: \"at\", at }`, `{ kind: \"every\", every_seconds (60 or more), starts_at? }` or `{ kind: \"cron\", expression (5 fields), timezone? (an IANA zone) }`",
);

export const Timer = z.object({
  id: Id,
  session_id: Id,
  name: str,
  schedule: Schedule,
  template: str,
  tools: z.array(str),
  access: Access,
  state: TimerState,
  next_due_at: Timestamp.nullable(),
  last_fired_at: Timestamp.nullable(),
  fire_count: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  error: str.nullable(),
  created_by: str,
  created_at: Timestamp,
  updated_at: Timestamp,
});

const timerId = Id.meta({ description: "The timer's id" });
const sessions = `${HARNESS_PREFIX}/sessions/{session_id}/timers`;
const one = `${HARNESS_PREFIX}/timers/{timer_id}`;

export const timers = methodsOf([
  defineMethod({
    method: "timers.create",
    transport: "rest",
    rest: { verb: "POST", route: sessions, status: 201 },
    summary: "Set a timer that wakes the session with the variables of an `agent_wake` (the answer echoes `approval`: the one approval, by the caller, of the tools and the access level the woken turns get; they never ask again)",
    params: z.strictObject({
      session_id: Id,
      name: str.min(1),
      schedule: Schedule,
      template: str.min(1).meta({ description: "The message of each woken turn; the host adds one line that names the firing" }),
      tools: z.array(str).meta({ description: "The exact tool list of the woken turn" }),
      access: Access,
    }),
    result: z.object({ timer: Timer, approval: z.object({ tools: z.array(str), access: Access }) }),
    errors: ["session_not_found", "session_forbidden", "invalid_input", "limit_reached"],
    scope: Scope.TurnsRun,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "timers.list",
    transport: "rest",
    rest: { verb: "GET", route: sessions, status: 200 },
    summary: "The timers of a session, oldest first",
    params: z.strictObject({ session_id: Id, state: TimerState.optional() }),
    result: z.object({ items: z.array(Timer) }),
    errors: ["session_not_found"],
    scope: Scope.SessionsRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "timers.get",
    transport: "rest",
    rest: { verb: "GET", route: one, status: 200 },
    summary: "One timer",
    params: z.strictObject({ timer_id: timerId }),
    result: Timer,
    errors: ["timer_not_found", "session_not_found"],
    scope: Scope.SessionsRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "timers.pause",
    transport: "rest",
    rest: { verb: "POST", route: `${one}/pause`, status: 200 },
    summary: "Pause an active timer (a timer in another state is answered unchanged)",
    params: z.strictObject({ timer_id: timerId }),
    result: Timer,
    errors: ["timer_not_found", "session_not_found", "session_forbidden"],
    scope: Scope.TurnsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "timers.resume",
    transport: "rest",
    rest: { verb: "POST", route: `${one}/resume`, status: 200 },
    summary: "Resume a paused timer; its next time is computed from now, it does not catch up",
    params: z.strictObject({ timer_id: timerId }),
    result: Timer,
    errors: ["timer_not_found", "session_not_found", "session_forbidden"],
    scope: Scope.TurnsRun,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "timers.cancel",
    transport: "rest",
    rest: { verb: "POST", route: `${one}/cancel`, status: 200 },
    summary: "Cancel a timer for good (a timer that has ended is answered unchanged)",
    params: z.strictObject({ timer_id: timerId }),
    result: Timer,
    errors: ["timer_not_found", "session_not_found", "session_forbidden"],
    scope: Scope.TurnsRun,
    ...NEW,
    idempotent: true,
  }),
]);
