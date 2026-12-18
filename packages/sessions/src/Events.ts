/**
 * The session layer's events: what happened to a turn around its loop, in the loop's own shape.
 *
 * The loop's events (`agent/events/Kinds.ts`) say what the agent did, from `request.received` to `turn.ended`. These say
 * what the session did around it: the session made, a request queued and applied, the turn written, taken by a worker,
 * prepared, and stored. Together they are a turn's trace, from the request to the response (`specs/agent-kit/06-sessions.md`):
 *
 *     session.created · request.queued · request.applied · turn.appended · turn.claimed · turn.separator (0 or more)
 *     · skill.loaded (0 or 1) · turn.prepared · <the loop's events> · turn.persisted · session.state_changed
 *
 * **One envelope.** Every event carries the loop's envelope (`id`, `kind`, `seq`, `at`, `agentId`, `conversationId`,
 * `caller`, `turnId`) and `sessionId`, so a reader reads both layers the same way. `id` is `<turnId>:<seq>` and `seq` is the
 * turn's one sequence: the session layer numbers its events before the loop, starts the loop after them, and goes on after
 * it (`TurnEvents`).
 *
 * **Not commits.** Each of these restates a row the session services already wrote (a session, a request, the turn): the
 * journal never sees them. They are trace and feed lines, `c: "session"`.
 *
 * **One that is not a turn's: `memory.changed`** (`MemoryChangedEvent`). A person edits a fact outside any turn, so it has
 * no place in a turn's `seq`: it restates a `SessionMemoryChange` row (written in the unit of the change, by the journal for
 * an extraction and by the memory services for the rest) with the session, never a `turnId` or `seq`. A host streams it.
 */

import { z } from "zod";
import { AiAgentEventKind, type AiAgentEvent, EVENT_CLASS } from "@agent-harness/agent/events/Kinds";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { MemoryChangeAction as MemoryChangeActions } from "./records/Memory";
import { QueueEditOutcome } from "./records/QueueLease";
import { TurnSeparatorSchema } from "./Separators";

/** The trace line class of every event here. */
export const SESSION_CLASS = "session";

export const SessionEventKind = {
  SessionCreated: "session.created",
  SessionStateChanged: "session.state_changed",
  RequestQueued: "request.queued",
  RequestApplied: "request.applied",
  RequestEditStarted: "request.edit_started",
  RequestEditEnded: "request.edit_ended",
  RequestPromoted: "request.promoted",
  RequestUpdated: "request.updated",
  TurnAppended: "turn.appended",
  TurnClaimed: "turn.claimed",
  TurnPrepared: "turn.prepared",
  TurnSeparator: "turn.separator",
  SkillLoaded: "skill.loaded",
  TurnPersisted: "turn.persisted",
} as const;
export type SessionEventKind = (typeof SessionEventKind)[keyof typeof SessionEventKind];

/** The fields of every session event: the loop's envelope and the session. */
const SESSION_EVENT_BASE = {
  /** `<turnId>:<seq>`, as a loop event's. */
  id: z.string().min(1),
  agentId: z.string().min(1),
  conversationId: z.string().min(1).nullable().default(null),
  caller: AiCallerSchema.nullable().default(null),
  turnId: z.string().min(1),
  seq: z.number().int().min(1),
  /** When it happened: for an event written later from a row, the row's time. */
  at: z.date(),
  messageId: z.string().nullable().default(null),
  sessionId: z.string().min(1),
};

const nullableString = z.string().nullable().default(null);
const counter = z.number().int().min(0);
const stringMap = z.record(z.string(), z.string()).default(() => ({}));

/** The session the turn is in was made: on the first turn of a session only. */
export const SessionCreatedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.SessionCreated).default(SessionEventKind.SessionCreated),
    sessionType: z.string(),
    ownerId: z.string(),
    trigger: z.string(),
    source: nullableString,
    labels: stringMap,
    idempotencyKey: nullableString,
    parentSessionId: nullableString,
    parentTurnId: nullableString,
  })
  .readonly();

export const SessionStateChangedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.SessionStateChanged).default(SessionEventKind.SessionStateChanged),
    fromState: z.string(),
    toState: z.string(),
  })
  .readonly();

/** A message that arrived while the session was busy was kept: one per request the turn was made from. */
export const RequestQueuedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestQueued).default(SessionEventKind.RequestQueued),
    requestId: z.string(),
    requestKind: z.string(),
    disposition: z.string(),
    authorId: z.string(),
    authorKind: z.string(),
    /** The queue's order, per session. */
    position: z.number().int(),
  })
  .readonly();

/** A queued request became this turn: `coalescedInto` names the request whose turn it joined, when it was merged. */
export const RequestAppliedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestApplied).default(SessionEventKind.RequestApplied),
    requestId: z.string(),
    coalescedInto: nullableString,
  })
  .readonly();

/** The turn's row was written, `pending` for a worker or `running` for the request that runs it. */
export const TurnAppendedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnAppended).default(SessionEventKind.TurnAppended),
    depth: z.number().int(),
    timelineId: z.string(),
    parentTurnId: nullableString,
    state: z.string(),
    metadata: stringMap,
  })
  .readonly();

/** A worker took the turn: `queuedMs` is how long it waited for one (0 for a turn its own request runs). */
export const TurnClaimedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnClaimed).default(SessionEventKind.TurnClaimed),
    worker: nullableString,
    queuedMs: counter,
    /** 2 and on: the turn was taken up again after it waited for a person. */
    attempt: z.number().int().min(1),
  })
  .readonly();

/** Settings resolved and the agent built: what the turn runs with, before its loop starts. */
export const TurnPreparedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnPrepared).default(SessionEventKind.TurnPrepared),
    sessionType: z.string(),
    graph: nullableString,
    harness: z.string(),
    typeSettingsVersion: z.number().int().nullable().default(null),
    /** The client's, opaque. */
    agentRevision: nullableString,
    model: nullableString,
    /** The earlier turns handed to the loop. */
    historyTurns: counter,
    /** The facts given to it. */
    memories: counter,
    /** The loop's effective settings, sparse. */
    settings: z.record(z.string(), z.unknown()).default(() => ({})),
  })
  .readonly();

/** Something changed since the timeline's previous turn (`Separators.ts`): written once, before `turn.prepared`. */
export const TurnSeparatorEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnSeparator).default(SessionEventKind.TurnSeparator),
    separator: TurnSeparatorSchema,
  })
  .readonly();

/** What the message loaded or could not load, written once on the turn's first run, after the separators (nothing when it named no skill). */
export const SkillLoadedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.SkillLoaded).default(SessionEventKind.SkillLoaded),
    /** The skills whose body was appended to the message, and its size. */
    skills: z.array(z.strictObject({ name: z.string().min(1), size: z.number().int().min(0) })).default(() => []),
    /** The skills a client named that the host could not resolve: a warning, the turn ran without them. */
    unresolved: z.array(z.string().min(1)).default(() => []),
    /** The tools the skills added (none yet: a skill grants no tool). */
    tools: z.array(z.string().min(1)).default(() => []),
  })
  .readonly();

/**
 * What was stored when the turn ended: its state and what it spent. Written by the process that ran it, or by the sweeper
 * that found it abandoned.
 */
export const TurnPersistedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnPersisted).default(SessionEventKind.TurnPersisted),
    state: z.string(),
    inputTokens: z.number().int().default(0),
    outputTokens: z.number().int().default(0),
    cacheReadTokens: z.number().int().default(0),
    cacheWriteTokens: z.number().int().default(0),
    steps: z.number().int().default(0),
    toolCalls: z.number().int().default(0),
    durationMs: z.number().int().default(0),
    waitedMs: z.number().int().default(0),
    /** A decimal string (the TS form of Python's `Decimal`); null when any message of the turn is unpriced. */
    costUsd: z.string().nullable().default(null),
    errorCode: nullableString,
    errorMessage: nullableString,
    /**
     * Why it did not complete, as the row holds it (`TurnCause.causeOfRow`): `category`, `code`, `message`, `detail` (with
     * its `source` and `retryable`). Stored, so it is on the row without the observe events (`turn.ended`) being stored. Null for a turn that completed.
     */
    cause: z.record(z.string(), z.unknown()).nullable().default(null),
  })
  .readonly();

const MemoryChangeActionSchema = z.enum([
  MemoryChangeActions.Extracted,
  MemoryChangeActions.Added,
  MemoryChangeActions.Edited,
  MemoryChangeActions.Removed,
]);

/**
 * What happened to a session's facts, and who did it: a session's event, not a turn's (no `turnId`, no `seq`).
 *
 * `memoryIds` are the facts it is about: the extracted ones; the added one; for an edit the fact that stands now, then the
 * one it superseded; for a removal the fact removed, then the history removed with it. An edit says what the fact said and
 * says now (blanked once either fact is removed). `by` is the caller's id; null for an extraction.
 */
export const MemoryChangedEventSchema = z
  .strictObject({
    kind: z.literal("memory.changed").default("memory.changed"),
    id: z.string(),
    sessionId: z.string(),
    action: MemoryChangeActionSchema,
    memoryIds: z.array(z.string()).readonly(),
    at: z.date(),
    /** The turn the (first) fact came from. */
    sourceTurnId: nullableString,
    oldStatement: nullableString,
    newStatement: nullableString,
    by: nullableString,
  })
  .readonly();
export type MemoryChangedEvent = z.infer<typeof MemoryChangedEventSchema>;

/** The fields of a queue event: not a turn's (no `turnId`, no `seq`), as `memory.changed` is not. `id` is unique to the event. */
const QUEUE_EVENT_BASE = {
  id: z.string().min(1),
  sessionId: z.string().min(1),
  at: z.date(),
  requestId: z.string().min(1),
};

/** A person took the edit lease of a queued message: the queue is held (no drain) until `request.edit_ended`. */
export const RequestEditStartedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestEditStarted).default(SessionEventKind.RequestEditStarted),
    holder: z.string(),
    expiresAt: z.date(),
  })
  .readonly();

/** The edit lease ended: the text was saved (`committed`), the edit was given up (`cancelled`), or the time ran out (`expired`). */
export const RequestEditEndedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestEditEnded).default(SessionEventKind.RequestEditEnded),
    outcome: z.enum([QueueEditOutcome.Committed, QueueEditOutcome.Cancelled, QueueEditOutcome.Expired]),
  })
  .readonly();

/** A queued message became a steer of the turn in flight (the same request, now `kind: steer`). */
export const RequestPromotedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestPromoted).default(SessionEventKind.RequestPromoted),
  })
  .readonly();

/** The text of a queued message was replaced in place. */
export const RequestUpdatedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestUpdated).default(SessionEventKind.RequestUpdated),
  })
  .readonly();

/** What the queue editor announces (`SessionEnv.onQueueEvent`): not part of a turn's trace. */
export type QueueEvent =
  | z.infer<typeof RequestEditStartedEventSchema>
  | z.infer<typeof RequestEditEndedEventSchema>
  | z.infer<typeof RequestPromotedEventSchema>
  | z.infer<typeof RequestUpdatedEventSchema>;

export const AiSessionEventSchema = z.discriminatedUnion("kind", [
  SessionCreatedEventSchema,
  SessionStateChangedEventSchema,
  RequestQueuedEventSchema,
  RequestAppliedEventSchema,
  TurnAppendedEventSchema,
  TurnClaimedEventSchema,
  TurnPreparedEventSchema,
  TurnSeparatorEventSchema,
  SkillLoadedEventSchema,
  TurnPersistedEventSchema,
]);
export type AiSessionEvent = z.infer<typeof AiSessionEventSchema>;

export const SESSION_KINDS: ReadonlySet<string> = new Set(Object.values(SessionEventKind));

/** What a turn's trace and feed carry. */
export type TraceEvent = AiAgentEvent | AiSessionEvent;

/** The `c` of the event's trace line: `session` for the session layer, `commit` or `observe` for the loop's. */
export function lineClass(event: TraceEvent): string {
  if (SESSION_KINDS.has(event.kind)) {
    return SESSION_CLASS;
  }
  return EVENT_CLASS[event.kind as AiAgentEventKind];
}
