import { z } from "zod";

import { HOST_LOOPS } from "../HostLoop";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { SubscriptionResult } from "../ws/Messages";
import { Id, OpenMap, Timestamp } from "../wire/Primitives";
import { UiChangedEvent } from "../wire/UiPlugin";
import { Job, PendingApproval, Session } from "../wire/Views";

// The subscriptions besides `turns.follow` (which is in Turns.ts with the other turn methods): `ws` only, no REST route.

const str = z.string();
const int = z.number().int();

/**
 * Sent once when the `after` of a subscription is older than what the event bus still keeps: events were lost. `floor` is the oldest
 * seq still kept, `head` the newest. Resync from a snapshot (a list call) and continue after `head`.
 */
export const WatchGap = z.object({ kind: z.literal("gap"), floor: int, head: int });

/** The events of a watch plus the gap marker (listed first: a loose event object must not swallow it). */
const withGap = <T extends z.ZodType>(event: T) => z.union([WatchGap, event]);

const sessionChange = z.union([
  z.object({ change: z.enum(["created", "updated"]), session: Session }),
  z.object({ change: z.literal("deleted"), session: z.object({ id: Id }) }),
  /** The end-of-turn snapshot of the working folder is taken: refresh `sessions.turn_changes.list`. */
  z.object({ change: z.literal("turn_changes"), session_id: Id, turn_id: Id, files: int.min(0).meta({ description: "How many files the turn changed" }) }),
]);

const approvalChange = z.union([
  z.object({ change: z.enum(["raised", "settled"]), approval: PendingApproval }),
  z.object({
    change: z.literal("raised"),
    turn: z.object({
      session_id: Id,
      turn_id: Id,
      kind: z.enum(["approval", "question"]),
      ask_id: str,
      tool: str,
      input: OpenMap,
      title: str,
      deadline: Timestamp.nullable(),
    }),
  }),
  z.object({ change: z.literal("settled"), turn_id: Id, ask_id: str }),
]);

/** One client that looks at a session: `focused` it has the session open, `typing` it is typing there. */
const PresenceViewer = z.object({ person_id: str, client_id: Id, focused: z.boolean(), typing: z.boolean() });

const jobChange = z.object({ change: z.enum(["started", "settled"]), job: Job });

/** A `MemoryChangedEvent`. */
const memoryChange = z.object({
  id: Id,
  session_id: Id,
  action: z.enum(["extracted", "added", "edited", "removed"]),
  memory_ids: z.array(Id),
  at: Timestamp,
  source_turn_id: Id.optional(),
  old_statement: str.optional(),
  new_statement: str.optional(),
  by: str.optional(),
});

/** A `HostEvent`: `error` is sent as `{ message }`, never a stack. */
const hostEvent = z.object({
  kind: z.enum(["ran", "failed"]),
  loop: z.enum(HOST_LOOPS),
  result: z.unknown().optional(),
  error: z.object({ message: str }).optional(),
});

export const subscriptions = methodsOf([
  defineMethod({
    method: "presence.watch",
    transport: "ws",
    summary: "Who looks at or types in one session: the viewers now, then the whole list after each change (in memory on one server process; not stored)",
    params: z.strictObject({ session_id: Id }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.SessionsRead,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/streams/presence` },
      event: z.object({ kind: z.enum(["snapshot", "changed"]), viewers: z.array(PresenceViewer) }),
      cursor: "a local counter of the events of this subscription, not a log position",
      replay: "none: a reconnect gets a new snapshot",
    },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "sessions.watch",
    transport: "ws",
    summary: "Changes to one session, or to every session the caller may view",
    params: z.strictObject({ session_id: Id.optional(), after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.SessionsRead,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/streams/sessions` },
      event: withGap(sessionChange),
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`: every matching event after that seq, deleted included; without `after` live only",
    },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "ui.watch",
    transport: "ws",
    summary: "The served UI set may have changed (event `ui_changed`, with the new revision when known): refetch `ui.contributions.list`",
    params: z.strictObject({ after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.Any,
    stream: { sse: { route: `${HARNESS_PREFIX}/streams/ui` }, event: withGap(UiChangedEvent), cursor: "the event's seq (a positive integer as a string)", replay: "from `after`" },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "approvals.watch",
    transport: "ws",
    summary: "Asks raised and settled at or below a session, or in every viewable session; the current waiting items first",
    params: z.strictObject({ session_id: Id.optional(), after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.ApprovalsRead,
    stream: {
      sse: { route: `${HARNESS_PREFIX}/streams/approvals` },
      event: withGap(approvalChange),
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`: the matching events after that seq. Without `after` the server sends the current waiting items first (result.replayed: true), then live",
    },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "jobs.watch",
    transport: "ws",
    summary: "Jobs of a session as they start and settle; the current running jobs first",
    params: z.strictObject({ session_id: Id, after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.JobsRead,
    stream: { sse: { route: `${HARNESS_PREFIX}/streams/jobs` }, event: withGap(jobChange), cursor: "the event's seq (a positive integer as a string)", replay: "from `after`. Without `after` the current running jobs first, then live" },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "memory.watch",
    transport: "ws",
    summary: "Memory changes of a session, or of every session of the tenant (a tenant admin)",
    params: z.strictObject({ session_id: Id.optional(), after: str.optional() }),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.MemoryRead,
    stream: { sse: { route: `${HARNESS_PREFIX}/streams/memory` }, event: withGap(memoryChange), cursor: "the event's seq (a positive integer as a string)", replay: "from `after`" },
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "host.events",
    transport: "ws",
    summary: "The host's loop ticks (not tenant-scoped: an operator's subscription)",
    params: z.strictObject({}),
    result: SubscriptionResult,
    errors: [],
    scope: Scope.AdminOperator,
    stream: { sse: { route: `${HARNESS_PREFIX}/streams/host` }, event: hostEvent, cursor: "the bus head when the tick was seen: not replayable (ticks are not stored)", replay: "none" },
    host: "onEvent",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
]);
