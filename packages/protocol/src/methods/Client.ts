import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";

// The client log (docs/LOGGING.md): the app reports slow and failed things it saw (a long task, an error, a slow or failed call) to the host log.
// An event holds a kind, a short name, numbers and a short error message: never a body, a prompt or a token.

/** What a client event is. One home: the app and the host both import it. */
export const ClientEventKind = {
  LongTask: "longtask",
  Error: "error",
  UnhandledRejection: "unhandled_rejection",
  SlowFetch: "slow_fetch",
  FailedFetch: "failed_fetch",
  ResizeProbe: "resize_probe",
} as const;
export type ClientEventKind = (typeof ClientEventKind)[keyof typeof ClientEventKind];

/** The most events one `client.log` call carries, and the most characters of a name or message. */
export const CLIENT_LOG_MAX_EVENTS = 20;
export const CLIENT_LOG_MAX_TEXT = 200;

export const ClientEvent = z.strictObject({
  kind: z.enum(Object.values(ClientEventKind) as [ClientEventKind, ...ClientEventKind[]]),
  name: z.string().max(CLIENT_LOG_MAX_TEXT).optional().meta({ description: "A fetch route (method and path) or an error name" }),
  message: z.string().max(CLIENT_LOG_MAX_TEXT).optional().meta({ description: "A short error message, never content" }),
  ms: z.number().min(0).max(3_600_000).optional(),
  status: z.number().int().min(0).max(999).optional(),
});

export const client = methodsOf([
  defineMethod({
    method: "client.log",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/client-log`, status: 200 },
    summary: "The app reports slow and failed things it saw (long tasks, errors, slow or failed calls) to the host log; a batch of at most 20 events, never content",
    params: z.strictObject({ events: z.array(ClientEvent).min(1).max(CLIENT_LOG_MAX_EVENTS) }),
    result: z.object({ logged: z.number().int() }),
    errors: [],
    scope: Scope.NotificationsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
