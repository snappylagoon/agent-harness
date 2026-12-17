import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { SubscriptionResult } from "../ws/Messages";
import { Id, OpenMap, Timestamp } from "../wire/Primitives";
import { WatchGap } from "./Subscriptions";

// The event bus on the wire (docs/EVENT_BUS.md): the stored events of the host, by topic pattern, with the real `seq` of each as its cursor.

const str = z.string();
const int = z.number().int();

/** A topic pattern: dotted lower snake_case words, `*` for one word, `**` as the last word for the rest. */
export const TopicPattern = z.string().regex(/^(?:[a-z0-9_]+|\*)(?:\.(?:[a-z0-9_]+|\*))*(?:\.\*\*)?$|^\*\*$/, { message: "a dotted topic pattern: words, `*` for one word, `**` as the last word" });

const types = z.array(TopicPattern).min(1).max(32);

/** One event of the log as the wire spells it (`toWire` of the event bus's `BusEvent`). */
export const BusEventView = z.object({
  seq: int.min(1),
  id: Id,
  type: str,
  source: str,
  subject: str.nullable(),
  time: Timestamp,
  data: OpenMap,
});

export const events = methodsOf([
  defineMethod({
    method: "events.subscribe",
    transport: "ws",
    summary: "The stored events of the host whose type matches a pattern, from a cursor, then live",
    params: z.strictObject({ types, after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.EventsRead,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/streams/events` },
      event: z.union([WatchGap, BusEventView]),
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`: every matching event after that seq; a gap marker first when it is older than the log keeps. Without `after` live only, and the subscribe result's cursor is the head of the log",
    },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "events.read",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/events`, status: 200 },
    summary: "A page of stored events whose type matches a pattern, after a seq",
    params: z.strictObject({
      types: types.meta({ description: "REST: repeated" }),
      after: int.min(0).default(0),
      limit: int.min(1).max(500).default(100),
    }),
    result: z.object({ events: z.array(BusEventView), floor: int, head: int }),
    errors: [],
    scope: Scope.EventsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
