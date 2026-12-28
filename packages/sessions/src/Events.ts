
import { z } from "zod";
import { AiAgentEventKind, type AiAgentEvent, EVENT_CLASS } from "@agent-harness/agent/events/Kinds";
import { AiCallerSchema } from "@agent-harness/core/Authoring";
import { MemoryChangeAction as MemoryChangeActions } from "./records/Memory";
import { QueueEditOutcome } from "./records/QueueLease";
import { TurnSeparatorSchema } from "./Separators";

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

const SESSION_EVENT_BASE = {
  id: z.string().min(1),
  agentId: z.string().min(1),
  conversationId: z.string().min(1).nullable().default(null),
  caller: AiCallerSchema.nullable().default(null),
  turnId: z.string().min(1),
  seq: z.number().int().min(1),
  at: z.date(),
  messageId: z.string().nullable().default(null),
  sessionId: z.string().min(1),
};

const nullableString = z.string().nullable().default(null);
const counter = z.number().int().min(0);
const stringMap = z.record(z.string(), z.string()).default(() => ({}));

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

export const RequestQueuedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestQueued).default(SessionEventKind.RequestQueued),
    requestId: z.string(),
    requestKind: z.string(),
    disposition: z.string(),
    authorId: z.string(),
    authorKind: z.string(),
    position: z.number().int(),
  })
  .readonly();

export const RequestAppliedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestApplied).default(SessionEventKind.RequestApplied),
    requestId: z.string(),
    coalescedInto: nullableString,
  })
  .readonly();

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

export const TurnClaimedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnClaimed).default(SessionEventKind.TurnClaimed),
    worker: nullableString,
    queuedMs: counter,
    attempt: z.number().int().min(1),
  })
  .readonly();

export const TurnPreparedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnPrepared).default(SessionEventKind.TurnPrepared),
    sessionType: z.string(),
    graph: nullableString,
    harness: z.string(),
    typeSettingsVersion: z.number().int().nullable().default(null),
    agentRevision: nullableString,
    model: nullableString,
    historyTurns: counter,
    memories: counter,
    settings: z.record(z.string(), z.unknown()).default(() => ({})),
  })
  .readonly();

export const TurnSeparatorEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.TurnSeparator).default(SessionEventKind.TurnSeparator),
    separator: TurnSeparatorSchema,
  })
  .readonly();

export const SkillLoadedEventSchema = z
  .strictObject({
    ...SESSION_EVENT_BASE,
    kind: z.literal(SessionEventKind.SkillLoaded).default(SessionEventKind.SkillLoaded),
    skills: z.array(z.strictObject({ name: z.string().min(1), size: z.number().int().min(0) })).default(() => []),
    unresolved: z.array(z.string().min(1)).default(() => []),
    tools: z.array(z.string().min(1)).default(() => []),
  })
  .readonly();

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
    costUsd: z.string().nullable().default(null),
    errorCode: nullableString,
    errorMessage: nullableString,
    cause: z.record(z.string(), z.unknown()).nullable().default(null),
  })
  .readonly();

const MemoryChangeActionSchema = z.enum([
  MemoryChangeActions.Extracted,
  MemoryChangeActions.Added,
  MemoryChangeActions.Edited,
  MemoryChangeActions.Removed,
]);

export const MemoryChangedEventSchema = z
  .strictObject({
    kind: z.literal("memory.changed").default("memory.changed"),
    id: z.string(),
    sessionId: z.string(),
    action: MemoryChangeActionSchema,
    memoryIds: z.array(z.string()).readonly(),
    at: z.date(),
    sourceTurnId: nullableString,
    oldStatement: nullableString,
    newStatement: nullableString,
    by: nullableString,
  })
  .readonly();
export type MemoryChangedEvent = z.infer<typeof MemoryChangedEventSchema>;

const QUEUE_EVENT_BASE = {
  id: z.string().min(1),
  sessionId: z.string().min(1),
  at: z.date(),
  requestId: z.string().min(1),
};

export const RequestEditStartedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestEditStarted).default(SessionEventKind.RequestEditStarted),
    holder: z.string(),
    expiresAt: z.date(),
  })
  .readonly();

export const RequestEditEndedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestEditEnded).default(SessionEventKind.RequestEditEnded),
    outcome: z.enum([QueueEditOutcome.Committed, QueueEditOutcome.Cancelled, QueueEditOutcome.Expired]),
  })
  .readonly();

export const RequestPromotedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestPromoted).default(SessionEventKind.RequestPromoted),
  })
  .readonly();

export const RequestUpdatedEventSchema = z
  .strictObject({
    ...QUEUE_EVENT_BASE,
    kind: z.literal(SessionEventKind.RequestUpdated).default(SessionEventKind.RequestUpdated),
  })
  .readonly();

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

export type TraceEvent = AiAgentEvent | AiSessionEvent;

export function lineClass(event: TraceEvent): string {
  if (SESSION_KINDS.has(event.kind)) {
    return SESSION_CLASS;
  }
  return EVENT_CLASS[event.kind as AiAgentEventKind];
}
