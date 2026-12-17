import { z } from "zod";

import { Id, Timestamp } from "../wire/Primitives";
import { verbatim } from "../wire/Verbatim";
import { Caller, TurnState } from "../wire/Views";

// The turn feed (docs/specs/PROTOCOL_CATALOGUE.md, 4.14 "The turn feed: a FeedLine"): the trace line `{ v, c, e }` as the trace
// writer stores it. Exception E2: `e` keeps the event's own camelCase field names, so a reader of the live feed and of the stored
// trace reads both the same way. The whole line is marked `verbatim`: `toWire` and `fromWire` never touch it.
//
// The catalogue lists each payload's field names, not their types, and says nothing of which are required. Where the code
// (`agent/src/events/Kinds.ts`, `sessions/src/Events.ts`) or the catalogue gives a type, it is used; the rest are `unknown` and
// optional. A client that does not know a `kind` ignores it. The `hook.*` events are not in the catalogue: they come from
// docs/HOOKS.md and `agent/src/events/Kinds.ts`.

const int = z.number().int();
const str = z.string();

/** Payload members whose type the catalogue states ("`step` is an integer; `node` a graph node's name") or the code fixes. */
const KNOWN: Readonly<Record<string, z.ZodType>> = {
  step: int,
  node: str,
  askId: str,
  count: int,
  attempt: int,
};

const payload = (names: readonly string[]): Record<string, z.ZodType> =>
  Object.fromEntries(names.map((name) => [name, (KNOWN[name] ?? z.unknown()).optional()]));

export type FeedClass = "commit" | "observe" | "session" | "marker";

type EventSpec = { readonly kind: string; readonly cls: FeedClass; readonly fields: readonly string[] };

/** The 44 loop events (`AiAgentEventKind`, catalogue 4.14), with the class of each. */
export const LOOP_EVENTS: readonly EventSpec[] = [
  { kind: "request.received", cls: "commit", fields: ["agent", "modelId", "budget", "enabled", "userMessageId", "previousId", "metadata", "routing", "routingModel", "autoApprove", "permissions", "withheld"] },
  { kind: "request.refused", cls: "observe", fields: ["error", "stage", "modelId", "requestedTools", "previousId", "metadata"] },
  { kind: "turn.started", cls: "commit", fields: ["step"] },
  { kind: "turn.ended", cls: "observe", fields: ["state", "spend", "answerMessageId", "exhaustedBy", "reason", "error", "cause"] },
  { kind: "turn.suspended", cls: "commit", fields: ["node", "step", "waiting", "deadline", "spend"] },
  { kind: "turn.resumed", cls: "commit", fields: ["node", "step", "waitedMs", "resolved"] },
  { kind: "context.building", cls: "observe", fields: ["step"] },
  { kind: "context.built", cls: "commit", fields: ["step", "messages", "tools", "unavailable"] },
  { kind: "model.requested", cls: "commit", fields: ["step", "purpose", "node", "address", "providerId", "wireId", "messageId", "context"] },
  { kind: "model.delta", cls: "observe", fields: ["messageId", "delta"] },
  { kind: "model.generated", cls: "commit", fields: ["step", "purpose", "node", "generation", "address"] },
  { kind: "model.retrying", cls: "observe", fields: ["step", "purpose", "node", "attempt", "delayS", "error", "reason", "maxOutputTokens", "reasoning", "shrunk"] },
  { kind: "model.failed", cls: "observe", fields: ["step", "purpose", "node", "error"] },
  { kind: "model.cache_miss_suspected", cls: "observe", fields: ["step", "node", "model", "inputTokens", "cacheWriteTokens"] },
  { kind: "skill.tools_checked", cls: "observe", fields: ["skill", "loaded", "unavailable"] },
  { kind: "message.appended", cls: "commit", fields: ["message", "index", "producedBy"] },
  { kind: "tool.calls_requested", cls: "commit", fields: ["step", "calls"] },
  { kind: "tool.approval_requested", cls: "commit", fields: ["call", "access", "askId", "accessReason"] },
  { kind: "tool.approval_accepted", cls: "commit", fields: ["call", "decidedBy", "automatic"] },
  { kind: "tool.approval_denied", cls: "commit", fields: ["call", "decidedBy", "reason"] },
  { kind: "tool.started", cls: "commit", fields: ["call"] },
  { kind: "tool.repair_requested", cls: "commit", fields: ["calls", "attempt", "requestMessageId"] },
  { kind: "tool.repaired", cls: "commit", fields: ["call", "repaired", "hidden"] },
  { kind: "tool.result", cls: "commit", fields: ["call", "why"] },
  { kind: "tool.redacted", cls: "observe", fields: ["call", "findings"] },
  { kind: "tool.mock_applied", cls: "observe", fields: ["call", "mock", "sequence"] },
  { kind: "ask.requested", cls: "commit", fields: ["ask", "call", "deadline"] },
  { kind: "ask.answered", cls: "commit", fields: ["ask", "call", "answer"] },
  { kind: "ask.declined", cls: "commit", fields: ["ask", "call", "answer"] },
  { kind: "ask.expired", cls: "commit", fields: ["ask", "call", "seconds"] },
  { kind: "permission.requested", cls: "commit", fields: ["ask", "call", "deadline"] },
  { kind: "permission.approved", cls: "commit", fields: ["ask", "call", "decidedBy", "duration"] },
  { kind: "permission.denied", cls: "commit", fields: ["ask", "call", "decidedBy", "reason"] },
  { kind: "graph.entered", cls: "observe", fields: ["node", "step", "enteredBy"] },
  { kind: "graph.exited", cls: "observe", fields: ["node", "step", "outcome", "elapsedMs"] },
  { kind: "graph.routed", cls: "observe", fields: ["step", "fromNode", "edge", "label", "toNode", "ends", "condition", "by"] },
  { kind: "graph.budget_checked", cls: "observe", fields: ["step", "remaining", "spent"] },
  // one event per run of an operation, carrying the run record and one attempt per executor tried (the title, the memories, a summary are written from it)
  { kind: "operation.completed", cls: "commit", fields: ["node", "run", "attempts", "error", "required"] },
  { kind: "operation.failed", cls: "commit", fields: ["node", "run", "attempts", "error", "required"] },
  { kind: "operation.skipped", cls: "commit", fields: ["node", "run", "attempts", "error", "required"] },
  { kind: "control.accepted", cls: "commit", fields: ["commandId", "command", "by", "ref"] },
  { kind: "control.applied", cls: "commit", fields: ["commandId", "command", "atBoundary", "by", "ref"] },
  { kind: "control.rejected", cls: "observe", fields: ["command", "reason", "ref"] },
  { kind: "job.started", cls: "observe", fields: ["jobId", "tool", "callId", "state"] },
  { kind: "job.settled", cls: "observe", fields: ["jobId", "tool", "callId", "state"] },
];

/** The 13 session events (`SessionEventKind`, `c: "session"`). The last four are the queue editor's: no `turnId` or `seq`, announced to the host (`onQueueEvent`), not part of a turn's trace. */
export const SESSION_EVENTS: readonly EventSpec[] = [
  { kind: "session.created", cls: "session", fields: ["sessionType", "ownerId", "trigger", "source", "labels", "idempotencyKey", "parentSessionId", "parentTurnId"] },
  { kind: "session.state_changed", cls: "session", fields: ["fromState", "toState"] },
  { kind: "request.queued", cls: "session", fields: ["requestId", "requestKind", "disposition", "authorId", "authorKind", "position"] },
  { kind: "request.applied", cls: "session", fields: ["requestId", "coalescedInto"] },
  { kind: "request.edit_started", cls: "session", fields: ["requestId", "holder", "expiresAt"] },
  { kind: "request.edit_ended", cls: "session", fields: ["requestId", "outcome"] },
  { kind: "request.promoted", cls: "session", fields: ["requestId"] },
  { kind: "request.updated", cls: "session", fields: ["requestId"] },
  { kind: "turn.appended", cls: "session", fields: ["depth", "timelineId", "parentTurnId", "state", "metadata"] },
  { kind: "turn.claimed", cls: "session", fields: ["worker", "queuedMs", "attempt"] },
  { kind: "turn.prepared", cls: "session", fields: ["sessionType", "graph", "harness", "typeSettingsVersion", "agentRevision", "model", "historyTurns", "memories", "settings"] },
  { kind: "turn.separator", cls: "session", fields: ["separator"] },
  { kind: "skill.loaded", cls: "session", fields: ["skills", "unresolved", "tools"] },
  { kind: "turn.persisted", cls: "session", fields: ["state", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "steps", "toolCalls", "durationMs", "waitedMs", "costUsd", "errorCode", "errorMessage", "cause"] },
];

/** The envelope every loop and session event carries (`seq` is from 1, rising by one across the loop and the session layer). */
const envelope = {
  id: str.optional().meta({ description: "`<turnId>:<seq>`" }),
  seq: int,
  at: Timestamp.optional(),
  agentId: str.optional(),
  conversationId: str.nullable().optional(),
  caller: Caller.nullable().optional(),
  turnId: Id.optional(),
  messageId: Id.nullable().optional(),
};

const eventOf = (spec: EventSpec) =>
  z.looseObject({
    kind: z.literal(spec.kind),
    ...envelope,
    ...(spec.cls === "session" ? { sessionId: Id } : {}),
    ...payload(spec.fields),
  });

const HookKind = z.enum(["observe", "gate"]);

/** The 3 `hook.*` events (observe class; docs/HOOKS.md). Typed from `agent/src/events/Kinds.ts`. */
export const HOOK_EVENT_KINDS = ["hook.started", "hook.completed", "hook.failed"] as const;

const hookEvents = [
  z.looseObject({
    kind: z.literal("hook.started"),
    ...envelope,
    hookId: str.min(1),
    hookEvent: str.min(1),
    hookKind: HookKind,
  }),
  z.looseObject({
    kind: z.literal("hook.completed"),
    ...envelope,
    hookId: str.min(1),
    hookEvent: str.min(1),
    hookKind: HookKind,
    decision: str.nullable().meta({ description: "What a gate decided (allow, block, ask, defer); null for an observer" }),
    elapsedMs: int.min(0),
  }),
  z.looseObject({
    kind: z.literal("hook.failed"),
    ...envelope,
    hookId: str.min(1),
    hookEvent: str.min(1),
    hookKind: HookKind,
    error: str,
    timedOut: z.boolean().default(false),
    blocked: z.boolean().default(false).meta({ description: "Whether the hook's failure policy stopped the call" }),
    elapsedMs: int.min(0),
  }),
] as const;

/** The markers (`c: "marker"`): the feed's own lines. */
export const MARKER_KINDS = ["feed.gap", "feed.end", "trace.dropped"] as const;

export const FeedGap = z.looseObject({ kind: z.literal("feed.gap"), after: int, through: int });
export const FeedEnd = z.looseObject({ kind: z.literal("feed.end"), state: TurnState, seq: int });
export const TraceDropped = z.looseObject({ kind: z.literal("trace.dropped"), seq: int, count: int });
const markers = [FeedGap, FeedEnd, TraceDropped] as const;

const eventsOf = (specs: readonly EventSpec[], cls: FeedClass) => specs.filter((spec) => spec.cls === cls).map(eventOf);

const line = <C extends FeedClass, E extends z.ZodType>(cls: C, event: E) =>
  z.object({ v: z.literal(1), c: z.literal(cls), e: event });

const commitEvents = eventsOf(LOOP_EVENTS, "commit");
// The hook events are class `observe`.
const observeEvents = [...eventsOf(LOOP_EVENTS, "observe"), ...hookEvents];
const sessionEvents = eventsOf(SESSION_EVENTS, "session");

type Union = Parameters<typeof z.discriminatedUnion>[1];

/** A feed line, as the live feed and the stored trace carry it. `v` is 1; `c` is the class of the line. */
export const FeedLine = verbatim(
  z.discriminatedUnion("c", [
    line("commit", z.discriminatedUnion("kind", commitEvents as unknown as Union)),
    line("observe", z.discriminatedUnion("kind", observeEvents as unknown as Union)),
    line("session", z.discriminatedUnion("kind", sessionEvents as unknown as Union)),
    line("marker", z.discriminatedUnion("kind", markers as unknown as Union)),
  ]),
  "E2: a feed line is the trace line as the trace writer stores it; the event keeps its own camelCase field names",
  "FeedLine",
);
export type FeedLine = z.infer<typeof FeedLine>;

/** Every kind a feed line can carry, by class. */
export const FEED_KINDS = {
  commit: LOOP_EVENTS.filter((spec) => spec.cls === "commit").map((spec) => spec.kind),
  observe: [...LOOP_EVENTS.filter((spec) => spec.cls === "observe").map((spec) => spec.kind), ...HOOK_EVENT_KINDS],
  session: SESSION_EVENTS.map((spec) => spec.kind),
  marker: [...MARKER_KINDS],
} as const;

/** The 44 loop event kinds the catalogue lists. */
export const LOOP_EVENT_KINDS: readonly string[] = LOOP_EVENTS.map((spec) => spec.kind);
export const SESSION_EVENT_KINDS: readonly string[] = SESSION_EVENTS.map((spec) => spec.kind);
