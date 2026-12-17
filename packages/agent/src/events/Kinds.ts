import { z } from "zod";

import { AiApprovalAskSchema, AiApprovalDurationSchema, AiAnswerSchema, AiQuestionAskSchema } from "@agent-harness/core/ask/index";
import { AiCallerSchema, AiTurnSchema, AiUsageSchema, AiMessageSchema } from "@agent-harness/core";
import { AiCallErrorSchema } from "@agent-harness/core/Errors";
import { AiDeltaSchema, AiReasoningEffortSchema } from "@agent-harness/core/generation/index";
import { OperationAttemptSchema, OperationEventKind, OperationRunSchema } from "@agent-harness/core/operations/Run";
import { AiToolCallSchema } from "../tools/Call";
import { AiToolAccessSchema } from "../tools/Contract";
import { AiPermissionSettingsSchema } from "../tools/Permissions";
import { AiAgentIdentitySchema } from "../AgentIdentity";
import { AiTurnCauseSchema } from "../records/Cause";
import { ModelInputSchema } from "../records/ModelInput";
import { AiBudgetDimensionSchema, AiLoopBudgetSchema, AiTurnSpendSchema } from "../records/Context";
import { AiDecimalSchema } from "../records/Money";
import { SkillToolWhySchema } from "../records/Catalog";
import { AiTurnOutcomeSchema } from "../records/Outcome";
import { AiGraphRouting, AiGraphRoutingSchema } from "../records/Routing";
import { AiWaitingOnSchema } from "../records/Suspension";

/**
 * The event catalogue: a closed set, each kind with its schema and its payload.
 *
 * Every event carries `agentId`, `turnId`, `seq` and `at` besides its payload. `seq` is assigned by the driver, monotonic
 * within the turn and continuing across resumes, so a commit handler is idempotent on `(turnId, seq)`. The class decides
 * delivery: a **commit** event is awaited by the commit subscriber before any observer sees it, and a failing commit is
 * thrown out of the run as `AiCommitError`; an **observe** event is best-effort: a sink that throws is logged and skipped.
 *
 * A request refused before a turn began emits one event, `request.refused`, and nothing else: no `request.received`, no
 * `turn.started`, no `turn.ended`. Those mean a turn exists.
 *
 * Every kind here is emitted, and a test fails when one is not. A feature that needs a new kind adds it with the code that
 * emits it (suspending a turn, trimming a context, forcing an ending), and `control.*` is emitted for `cancel` only, the
 * one command there is.
 *
 * Each kind is three names, as in Python it was one class: `AiXEvent` is the definition (the value `emit` takes: its
 * `kind` and `schema`), `AiXEventSchema` its schema, and `AiXEvent` (the type) the event. Python's methods on events are
 * functions: `aiEventClass`, `aiEventToolNames`, `aiEventMessageRef`.
 */

export const AiAgentEventKind = {
  RequestReceived: "request.received",
  RequestRefused: "request.refused",
  TurnStarted: "turn.started",
  TurnEnded: "turn.ended",
  TurnSuspended: "turn.suspended",
  TurnResumed: "turn.resumed",
  ContextBuilding: "context.building",
  ContextBuilt: "context.built",
  SkillToolsChecked: "skill.tools_checked",
  ModelRequested: "model.requested",
  ModelDelta: "model.delta",
  ModelGenerated: "model.generated",
  ModelRetrying: "model.retrying",
  ModelFailed: "model.failed",
  ModelCacheMissSuspected: "model.cache_miss_suspected",
  MessageAppended: "message.appended",
  ToolCallsRequested: "tool.calls_requested",
  ToolApprovalRequested: "tool.approval_requested",
  ToolApprovalAccepted: "tool.approval_accepted",
  ToolApprovalDenied: "tool.approval_denied",
  AskRequested: "ask.requested",
  AskAnswered: "ask.answered",
  AskDeclined: "ask.declined",
  AskExpired: "ask.expired",
  PermissionRequested: "permission.requested",
  PermissionApproved: "permission.approved",
  PermissionDenied: "permission.denied",
  ToolStarted: "tool.started",
  ToolRepairRequested: "tool.repair_requested",
  ToolRepaired: "tool.repaired",
  ToolResult: "tool.result",
  ToolRedacted: "tool.redacted",
  ToolMockApplied: "tool.mock_applied",
  GraphEntered: "graph.entered",
  GraphExited: "graph.exited",
  GraphRouted: "graph.routed",
  GraphBudgetChecked: "graph.budget_checked",
  OperationCompleted: OperationEventKind.Completed,
  OperationFailed: OperationEventKind.Failed,
  OperationSkipped: OperationEventKind.Skipped,
  ControlAccepted: "control.accepted",
  ControlApplied: "control.applied",
  ControlRejected: "control.rejected",
  JobStarted: "job.started",
  JobSettled: "job.settled",
  HookStarted: "hook.started",
  HookCompleted: "hook.completed",
  HookFailed: "hook.failed",
} as const;
export type AiAgentEventKind = (typeof AiAgentEventKind)[keyof typeof AiAgentEventKind];
export const AiAgentEventKindSchema = z.enum(AiAgentEventKind);

/** Every kind there is, as a set: what `onKinds` checks a name against. */
export const AI_AGENT_EVENT_KINDS: ReadonlySet<string> = new Set(Object.values(AiAgentEventKind));

export const AiEventClass = { Commit: "commit", Observe: "observe" } as const;
export type AiEventClass = (typeof AiEventClass)[keyof typeof AiEventClass];

const K = AiAgentEventKind;
const COMMIT = AiEventClass.Commit;
const OBSERVE = AiEventClass.Observe;

export const EVENT_CLASS: Readonly<Record<AiAgentEventKind, AiEventClass>> = {
  [K.RequestReceived]: COMMIT,
  [K.RequestRefused]: OBSERVE, // no turn exists, so there is nothing to commit
  [K.TurnStarted]: COMMIT,
  [K.TurnEnded]: OBSERVE, // announced, not trusted: the response is what the record is written from
  [K.TurnSuspended]: COMMIT, // the turn waits for a person: what it waits on is on the record, or it is not suspended
  [K.TurnResumed]: COMMIT, // and so is what arrived for it
  [K.ContextBuilding]: OBSERVE,
  [K.ContextBuilt]: COMMIT,
  [K.SkillToolsChecked]: OBSERVE, // a warning for a person: nothing is stored from it
  [K.ModelRequested]: COMMIT,
  [K.ModelDelta]: OBSERVE,
  [K.ModelGenerated]: COMMIT,
  [K.ModelRetrying]: OBSERVE,
  [K.ModelFailed]: OBSERVE,
  [K.ModelCacheMissSuspected]: OBSERVE, // a diagnostic: nothing is stored from it
  [K.MessageAppended]: COMMIT,
  [K.ToolCallsRequested]: COMMIT,
  [K.ToolApprovalRequested]: COMMIT,
  [K.ToolApprovalAccepted]: COMMIT,
  [K.ToolApprovalDenied]: COMMIT,
  [K.AskRequested]: COMMIT,
  [K.AskAnswered]: COMMIT, // what the person answered shapes the run, so it is on the record or the turn stops
  [K.AskDeclined]: COMMIT,
  [K.AskExpired]: COMMIT,
  [K.PermissionRequested]: COMMIT,
  [K.PermissionApproved]: COMMIT, // what a person allowed shapes the run, so it is on the record or the turn stops
  [K.PermissionDenied]: COMMIT,
  [K.ToolStarted]: COMMIT,
  [K.ToolRepairRequested]: COMMIT,
  [K.ToolRepaired]: COMMIT,
  [K.ToolResult]: COMMIT,
  [K.ToolRedacted]: OBSERVE, // the result says what the model read; this says what was taken out of it
  [K.ToolMockApplied]: OBSERVE,
  [K.GraphEntered]: OBSERVE,
  [K.GraphExited]: OBSERVE,
  [K.GraphRouted]: OBSERVE,
  [K.GraphBudgetChecked]: OBSERVE,
  [K.OperationCompleted]: COMMIT, // the run record: a host stores it and writes its projections (the title, the memories, a summary) from it
  [K.OperationFailed]: COMMIT,
  [K.OperationSkipped]: COMMIT,
  [K.ControlAccepted]: COMMIT,
  [K.ControlApplied]: COMMIT,
  [K.ControlRejected]: OBSERVE,
  // a job is the job host's record, not the turn's: these only announce it
  [K.JobStarted]: OBSERVE,
  [K.JobSettled]: OBSERVE,
  [K.HookStarted]: OBSERVE, // what a hook did is audit, never what the run waits on
  [K.HookCompleted]: OBSERVE,
  [K.HookFailed]: OBSERVE,
};

/** Where `start` refused a request, in the order it checks. */
export const AiRefusalStage = {
  /** The request's own fields, before `start` ran. */
  Arguments: "arguments",
  /** Which tools the request asks for, against the enabled list. */
  Tools: "tools",
  Settings: "settings",
  History: "history",
  Input: "input",
  Context: "context",
  /** The routing a request asked for, or the model it names. */
  Routing: "routing",
  /** What a resume was given to answer a suspended turn. */
  Resolutions: "resolutions",
} as const;
export type AiRefusalStage = (typeof AiRefusalStage)[keyof typeof AiRefusalStage];
export const AiRefusalStageSchema = z.enum(AiRefusalStage);

/** Why a model call was made: a pass of the turn, a repair, or the choice of where to go next. */
export const AiModelPurpose = {
  Turn: "turn",
  Repair: "repair",
  /** The assistant choosing among a node's offers. */
  Route: "route",
} as const;
export type AiModelPurpose = (typeof AiModelPurpose)[keyof typeof AiModelPurpose];
export const AiModelPurposeSchema = z.enum(AiModelPurpose);

/** Who put a message in the transcript. */
export const AiMessageSource = {
  /** The user message a request started with. */
  Request: "request",
  /** An assistant message `generate` appended. */
  Model: "model",
  /** The results `run tools` wrote. */
  Tools: "tools",
  /** A step's record: what one node run decided and recorded. */
  Step: "step",
  /** The loop's request to call a tool again with a corrected input. */
  Repair: "repair",
  /** The error results the closing step wrote. */
  Closing: "closing",
  /** The `user` message a `summarize` node wrote, which stands in for earlier messages. */
  Summary: "summary",
  /** The `user` message of an `inject` or a `redirect`: a person changed the turn in flight. */
  Steer: "steer",
} as const;
export type AiMessageSource = (typeof AiMessageSource)[keyof typeof AiMessageSource];
export const AiMessageSourceSchema = z.enum(AiMessageSource);

/** The commands a run takes: `cancel`, and the two that steer (`inject`, `redirect`). The rest come with `control`. */
export const AiAgentCommandName = {
  Cancel: "cancel",
  /** A message added before the next model call. */
  Inject: "inject",
  /** The open calls abandoned, then a message: a new goal. */
  Redirect: "redirect",
} as const;
export type AiAgentCommandName = (typeof AiAgentCommandName)[keyof typeof AiAgentCommandName];
export const AiAgentCommandNameSchema = z.enum(AiAgentCommandName);

/** Where a command took effect: a gate, for `cancel`; before a model call or after a node, for a steer. */
export const AiBoundary = {
  /** Cancel during generate, before dispatch, between results. */
  Gate: "gate",
  /** An inject: after the batch resolved, before the next model call. */
  BeforeModel: "before_model",
  /** A redirect: after the node that was running, its open calls abandoned. */
  AfterNode: "after_node",
} as const;
export type AiBoundary = (typeof AiBoundary)[keyof typeof AiBoundary];
export const AiBoundarySchema = z.enum(AiBoundary);

// ── definitions ─────────────────────────────────────────────────────────────────

/** The fields of every event, whatever its kind (`_Event`). */
const EVENT_BASE = {
  /** `<turnId>:<seq>`: a key a store can upsert on and search. */
  id: z.string().min(1),
  agentId: z.string().min(1),
  /** The chain: event, message, turn, conversation. */
  conversationId: z.string().min(1).nullable().default(null),
  /** Whom the turn is for: on every event, so usage and cost read off the record. */
  caller: AiCallerSchema.nullable().default(null),
  turnId: z.string().min(1),
  seq: z.number().int().min(1),
  at: z.date(),
  /** The message the event is about, when it is about one. */
  messageId: z.string().nullable().default(null),
};

function defineEvent<const N extends AiAgentEventKind, Shape extends z.ZodRawShape>(kind: N, shape: Shape) {
  const schema = z
    .strictObject({
      ...EVENT_BASE,
      kind: z.literal(kind).default(kind),
      ...shape,
    })
    .readonly();
  return { kind, schema } as const;
}

const step = z.number().int();
const nullableString = z.string().nullable().default(null);
const nodeName = z.string();

// ── turn ────────────────────────────────────────────────────────────────────────

export const AiRequestReceivedEvent = defineEvent(K.RequestReceived, {
  agent: AiAgentIdentitySchema,
  modelId: z.string(),
  budget: AiLoopBudgetSchema,
  enabled: z.array(z.string()).readonly(),
  userMessageId: z.string(),
  previousId: nullableString,
  metadata: z.record(z.string(), z.string()).default(() => ({})),
  routing: AiGraphRoutingSchema.default(AiGraphRouting.Rules),
  /** Who routes under `assistant`; `null`: the agent's own model. */
  routingModel: nullableString,
  /** What runs without asking, for this turn. */
  autoApprove: AiToolAccessSchema.nullable().default(null),
  /** The turn's mode and rules (`tools/Permissions.ts`). */
  permissions: AiPermissionSettingsSchema.nullable().default(null),
  /** Tools left out for want of a yes: `needs_approval`, `unclassified`. */
  withheld: z.record(z.string(), z.string()).default(() => ({})),
});

/**
 * A request refused before a turn began: the only event it emits, with `seq` 1. `error.code` is what to branch on. The
 * input is left out: it can be large, and it is the caller's own.
 */
export const AiRequestRefusedEvent = defineEvent(K.RequestRefused, {
  error: AiCallErrorSchema,
  stage: AiRefusalStageSchema,
  /** The model the request would have run on: its own, else the agent's default. */
  modelId: z.string(),
  /** `null`: the agent's whole enabled list. */
  requestedTools: z.array(z.string()).readonly().nullable().default(null),
  previousId: nullableString,
  metadata: z.record(z.string(), z.string()).default(() => ({})),
});

export const AiTurnStartedEvent = defineEvent(K.TurnStarted, { step });

export const AiTurnEndedEvent = defineEvent(K.TurnEnded, {
  state: AiTurnOutcomeSchema,
  spend: AiTurnSpendSchema,
  answerMessageId: nullableString,
  exhaustedBy: AiBudgetDimensionSchema.nullable().default(null),
  reason: nullableString,
  /** When `failed`: why. */
  error: AiCallErrorSchema.nullable().default(null),
  /** Why it did not complete, labelled (`records/Cause.ts`); `null` when completed. */
  cause: AiTurnCauseSchema.nullable().default(null),
});

/**
 * The turn stopped without ending: it waits for a person, with its calls left open. It is not `turn.ended`: the turn goes
 * on when `AiAgent.resume` is given what it waits on.
 */
export const AiTurnSuspendedEvent = defineEvent(K.TurnSuspended, {
  /** The node that will be entered again. */
  node: nodeName,
  step,
  waiting: z.array(AiWaitingOnSchema).readonly(),
  /** The first of the waiting entries' deadlines. */
  deadline: z.date().nullable().default(null),
  spend: AiTurnSpendSchema,
});

/** A suspended turn went on, with what arrived for it. `waitedMs` is the time it was suspended: it is not spent. */
export const AiTurnResumedEvent = defineEvent(K.TurnResumed, {
  /** The node it entered again. */
  node: nodeName,
  step,
  waitedMs: z.number().int().min(0),
  /** The asks that were answered, expired or abandoned. */
  resolved: z
    .array(z.string())
    .readonly()
    .default(() => []),
});

// ── context ─────────────────────────────────────────────────────────────────────

export const AiContextBuildingEvent = defineEvent(K.ContextBuilding, { step });

/** Counts and names only: the whole prompt lands durably once, on `model.requested`. */
export const AiContextBuiltEvent = defineEvent(K.ContextBuilt, {
  step,
  messages: z.number().int(),
  tools: z.array(z.string()).readonly(),
  /** Enabled tools the runtime does not serve. */
  unavailable: z
    .array(z.string())
    .readonly()
    .default(() => []),
});

/** What a skill's `allowed-tools` came to for the turn: the names loaded, and those that could not be (and why). */
export const AiSkillToolsCheckedEvent = defineEvent(K.SkillToolsChecked, {
  skill: z.string(),
  loaded: z.array(z.string()).readonly(),
  unavailable: z.array(z.strictObject({ name: z.string(), why: SkillToolWhySchema }).readonly()).readonly(),
});

// ── model ───────────────────────────────────────────────────────────────────────

export const AiModelRequestedEvent = defineEvent(K.ModelRequested, {
  step,
  purpose: AiModelPurposeSchema,
  /** The node that made the call. */
  node: nullableString,
  address: z.string(),
  // From `AiCall.started` when the generator is `AiClient`; a generator that announces nothing leaves them unset, and the
  // answer's message gets its id when it is appended.
  providerId: nullableString,
  wireId: nullableString,
  /** The id the answer's message will carry. */
  messageId: nullableString,
  /** What the request was built from, as stored: the transcript's messages (a stored file is a reference, never bytes), the system, the tools and the settings. */
  context: ModelInputSchema,
  /** What the request is made of, part by part (an estimate; `core/ContextComposition.ts`): the skills, instructions, memory recall and each tool named. Null when the emitter did not count it. */
  composition: z
    .array(z.strictObject({ kind: z.string().min(1), name: nullableString, tokens: z.number().int().min(0) }).readonly())
    .readonly()
    .nullable()
    .default(null),
});

export const AiModelDeltaEvent = defineEvent(K.ModelDelta, {
  messageId: nullableString,
  delta: AiDeltaSchema,
});

export const AiModelGeneratedEvent = defineEvent(K.ModelGenerated, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  generation: AiTurnSchema,
  /** Where the call went, `provider:model`: the model that answered, after any routing. */
  address: nullableString,
});

/**
 * An attempt failed and the call is made again: the model struggling, which `model.failed` (the final error) never shows. A
 * binding that retries a retryable error announces it after waiting `delayS` (a stream retries only before its first
 * delta). `generate` announces its own recovery from a call stopped on a cap (`engine/Recovery.ts`), with `reason`
 * (`output_truncated` or `context_window_exceeded`) and what it changed: the new `maxOutputTokens` or `reasoning` effort,
 * or the tool results it cut down in what is sent (`shrunk`: characters cut, by `toolUseId`).
 */
export const AiModelRetryingEvent = defineEvent(K.ModelRetrying, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  /** The attempt that failed. */
  attempt: z.number().int().min(1),
  delayS: z.number().min(0),
  error: AiCallErrorSchema,
  /** A recovery's: why the call is made again; `null` for a binding's retry. */
  reason: nullableString,
  /** The cap the retry asks for, when the recovery changed it. */
  maxOutputTokens: z.number().int().nullable().default(null),
  /** The effort the retry asks for, when the recovery lowered it. */
  reasoning: AiReasoningEffortSchema.nullable().default(null),
  /** Characters cut from each tool result sent, by `toolUseId`. */
  shrunk: z.record(z.string(), z.number().int()).default(() => ({})),
});

export const AiModelFailedEvent = defineEvent(K.ModelFailed, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  error: AiCallErrorSchema,
});

/**
 * A cache point went on the request, an earlier call of the conversation had been made, and the provider read nothing
 * back (`cacheReadTokens` 0): the prefix changed, the lifetime ran out, or the prefix is below the model's minimum
 * (`cacheWriteTokens` 0 as well). A diagnostic for the person reading a trace; it never changes the turn.
 */
export const AiModelCacheMissSuspectedEvent = defineEvent(K.ModelCacheMissSuspected, {
  step,
  node: nullableString,
  model: z.string(),
  inputTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
});

export const AiMessageAppendedEvent = defineEvent(K.MessageAppended, {
  message: AiMessageSchema,
  /** The message's position in the transcript. */
  index: z.number().int().min(0),
  producedBy: AiMessageSourceSchema,
});

// ── tools ───────────────────────────────────────────────────────────────────────

/**
 * The model asked for a batch of tools: parsed, before anything is dispatched, every call `pending`. A call's life then
 * reads `tool.approval_requested` · `tool.approval_accepted` or `tool.approval_denied` · `tool.started` · `tool.result`,
 * each carrying the call as it is after that step.
 */
export const AiToolCallsRequestedEvent = defineEvent(K.ToolCallsRequested, {
  step,
  calls: z.array(AiToolCallSchema).readonly(),
});

/**
 * A call whose tool needs a person has started waiting for one. `call` is `awaiting_reply`, with its `input` (the exact
 * input the person approves) and its `deadline`; `access` says what the tool can do, so a notification needs nothing else.
 */
export const AiToolApprovalRequestedEvent = defineEvent(K.ToolApprovalRequested, {
  call: AiToolCallSchema,
  access: AiToolAccessSchema,
  /** What an answer names (`answerTurn`, `resolveTurn`): `approve:<tool_use_id>`. */
  askId: nullableString,
  /** Why `access` is what it is, when the client said (`unknown`: `catalog_unavailable`, `unclassified`). */
  accessReason: nullableString,
});

/** A person approved the call, for its exact input: `call` is `replied`, and `decidedBy` is who. */
export const AiToolApprovalAcceptedEvent = defineEvent(K.ToolApprovalAccepted, {
  call: AiToolCallSchema,
  decidedBy: z.string().min(1),
  /** Nobody was asked: the run allowed it (`autoApprove`, or a yes given earlier). */
  automatic: z.boolean().default(false),
});

/**
 * The call will not run, and the turn ends with it. `decidedBy` is the person who declined, or `timeout` when nobody
 * answered in time, or `approver` when the approval hold itself failed; `reason` is why. The call's own end follows as
 * `tool.result`.
 */
export const AiToolApprovalDeniedEvent = defineEvent(K.ToolApprovalDenied, {
  call: AiToolCallSchema,
  decidedBy: z.string().min(1),
  reason: z.string().min(1),
});

/** An ask event's fields: the ask, and the tool call it came from (`null` when the loop asks about something of its own). */
const ASK_CALL = AiToolCallSchema.nullable().default(null);

/** A person is being asked the questions of `ask`, and the call waits. `deadline` is when the wait ends, or `null`. */
export const AiAskRequestedEvent = defineEvent(K.AskRequested, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  deadline: z.date().nullable().default(null),
});

/** The person answered: `answer` fits `ask`, and is on the record. `call` is `replied`. */
export const AiAskAnsweredEvent = defineEvent(K.AskAnswered, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  answer: AiAnswerSchema,
});

/** The person chose not to answer. It is an answer: the model is told, and the run goes on. */
export const AiAskDeclinedEvent = defineEvent(K.AskDeclined, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  answer: AiAnswerSchema,
});

/** Nobody answered within `seconds`. The model is told no answer came; nothing is filled in. */
export const AiAskExpiredEvent = defineEvent(K.AskExpired, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  seconds: z.number(),
});

/**
 * A person is being asked whether the agent may do something beyond one tool call: `ask.context` has the `capability`,
 * the `scope` and the `duration` asked for. `deadline` is when the wait ends, or `null`.
 */
export const AiPermissionRequestedEvent = defineEvent(K.PermissionRequested, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  deadline: z.date().nullable().default(null),
});

/** A person allowed it, for `duration` (no wider than asked). `decidedBy` is who. */
export const AiPermissionApprovedEvent = defineEvent(K.PermissionApproved, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  decidedBy: z.string().min(1),
  duration: AiApprovalDurationSchema,
});

/** A person, or a timeout, or a broken approver, said no. The turn goes on: a no is something the agent can act on. */
export const AiPermissionDeniedEvent = defineEvent(K.PermissionDenied, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  decidedBy: z.string().min(1),
  reason: z.string().min(1),
});

/**
 * The call has its slot (`maxConcurrent`) and is running: `call` is `running`. A call that waits for a slot is `pending`
 * until now. `call.dispatchedAt` is when its batch was dispatched; this event's `at` is when it actually started.
 */
export const AiToolStartedEvent = defineEvent(K.ToolStarted, { call: AiToolCallSchema });

/**
 * A tool call failed with an input that does not fit: the loop asked the model, in the conversation, to call it again
 * corrected. `calls` are the failed calls, each with its error. `attempt` counts the rounds of one chain, and
 * `requestMessageId` is the `user` message that asks.
 */
export const AiToolRepairRequestedEvent = defineEvent(K.ToolRepairRequested, {
  calls: z.array(AiToolCallSchema).readonly(),
  attempt: z.number().int().min(1),
  requestMessageId: z.string().min(1),
});

/**
 * A corrected call worked: `call` is the call that succeeded, and `repaired` the failed calls it replaced. When the whole
 * failed batch was repaired, its messages are left out of what the model sees from here on.
 */
export const AiToolRepairedEvent = defineEvent(K.ToolRepaired, {
  call: AiToolCallSchema,
  repaired: z.array(z.string()).min(1).readonly(),
  /** Whether the failed attempt's messages were left out of the context. */
  hidden: z.boolean().default(false),
});

/**
 * The call's end, whatever it was: `call.state` is `succeeded`, `failed`, `denied` or `canceled`, with its result or its
 * error. `tool.approval_denied` is the decision, this is the end; a denied call has both. `why` is the closing reason,
 * when the closing step wrote it.
 */
export const AiToolResultEvent = defineEvent(K.ToolResult, {
  call: AiToolCallSchema,
  why: nullableString,
});

/**
 * A screen took something out of the call's result before the model read it (`redactToolResults`): how much of what kind.
 * Before the call's `tool.result`.
 */
export const AiToolRedactedEvent = defineEvent(K.ToolRedacted, {
  call: AiToolCallSchema,
  /** By kind (`EMAIL`, `PHONE` ...): how many were taken out. */
  findings: z.record(z.string(), z.number().int()),
});

/** A mock answered the call instead of the tool: which, and which of the tool's mocks in order. Before the call's `tool.result`. */
export const AiToolMockAppliedEvent = defineEvent(K.ToolMockApplied, {
  call: AiToolCallSchema,
  mock: nullableString,
  sequence: z.number().int().min(0),
});

// ── graph ───────────────────────────────────────────────────────────────────────

export const AiGraphEnteredEvent = defineEvent(K.GraphEntered, {
  /** The node's name, in its graph's vocabulary. */
  node: nodeName,
  step,
  /** The edge that led here. */
  enteredBy: nullableString,
});

export const AiGraphExitedEvent = defineEvent(K.GraphExited, {
  node: nodeName,
  step,
  outcome: z.string(),
  /** How long the node took, by the clock. */
  elapsedMs: z.number().int().min(0).default(0),
});

/**
 * The graph chose where to go after a node: `fromNode` to `toNode`, or to an ending (`ends`), by the edge `edge`, named
 * `label`. `condition` says why, when the transition had one.
 */
export const AiGraphRoutedEvent = defineEvent(K.GraphRouted, {
  step,
  fromNode: z.string(),
  edge: z.string(),
  label: z.string(),
  /** The next node, or `null` when the turn ends. */
  toNode: nullableString,
  /** How it ends, when it does. */
  ends: AiTurnOutcomeSchema.nullable().default(null),
  condition: nullableString,
  /** Who chose: a rule, the assistant, or the default. */
  by: z.enum(["rule", "assistant", "default"]).default("rule"),
});

export const AiBudgetRemainingSchema = z
  .strictObject({
    /** `null`: the budget has no step limit. */
    steps: z.number().int().nullable().default(null),
    /** `null`: the budget has no token limit. */
    tokens: z.number().int().nullable().default(null),
    /** `null`: the budget has no time limit. */
    seconds: z.number().nullable().default(null),
    /** When the budget has a `maxCostUsd`. */
    costUsd: AiDecimalSchema.nullable().default(null),
  })
  .readonly();
export type AiBudgetRemaining = z.infer<typeof AiBudgetRemainingSchema>;

/**
 * The budget, judged before a model call: what is left, and `spent` when an allowance ran out (the turn ends `exhausted`
 * right after).
 */
export const AiBudgetCheckedEvent = defineEvent(K.GraphBudgetChecked, {
  step,
  remaining: AiBudgetRemainingSchema,
  /** The allowance that ran out, if one did. */
  spent: AiBudgetDimensionSchema.nullable().default(null),
});

// ── control ─────────────────────────────────────────────────────────────────────

/**
 * One run of an operation (`operations/Run.ts`): the run record and its attempts, in one event. `operation.completed` when it
 * made its result, `operation.failed` when it failed or went to a person, `operation.skipped` when it did not call a model
 * (the run's `skipReason` says why). Each carries the whole run: a projection (the title, the memories, a summary) is written
 * from it by subscribing to the operation, never from an event of its own.
 */
const operationRun = {
  node: nodeName,
  run: OperationRunSchema,
  attempts: z.array(OperationAttemptSchema).readonly(),
  /** The error that ended the run, when it failed. */
  error: AiCallErrorSchema.nullable().default(null),
  /** A failed required operation fails the turn. */
  required: z.boolean().default(false),
};

export const AiOperationCompletedEvent = defineEvent(K.OperationCompleted, operationRun);
export const AiOperationFailedEvent = defineEvent(K.OperationFailed, operationRun);
export const AiOperationSkippedEvent = defineEvent(K.OperationSkipped, operationRun);


export const AiControlAcceptedEvent = defineEvent(K.ControlAccepted, {
  commandId: z.string(),
  command: AiAgentCommandNameSchema,
  /** Who steered, for a steer. */
  by: nullableString,
  /** The host's reference for the request. */
  ref: nullableString,
});

export const AiControlAppliedEvent = defineEvent(K.ControlApplied, {
  commandId: z.string(),
  command: AiAgentCommandNameSchema,
  atBoundary: AiBoundarySchema,
  /** Who steered, for a steer: `messageId` is the message that came of it. */
  by: nullableString,
  ref: nullableString,
});

export const AiControlRejectedEvent = defineEvent(K.ControlRejected, {
  command: AiAgentCommandNameSchema,
  reason: z.string(),
  /** The host's reference for a steer that was never applied. */
  ref: nullableString,
});

/**
 * A call started a background job (`tools/Jobs.ts`): its handle was the call's result. `state` is `running`. Announced by the
 * turn that started it; a job that ends after the turn did is not announced here (the host's `onSettled` tells the app).
 */
export const AiJobStartedEvent = defineEvent(K.JobStarted, {
  jobId: z.string().min(1),
  tool: z.string().min(1),
  callId: z.string().min(1),
  state: z.string().min(1),
});

/** A job the turn started ended while the turn still ran; `state` is its terminal state. */
export const AiJobSettledEvent = defineEvent(K.JobSettled, {
  jobId: z.string().min(1),
  tool: z.string().min(1),
  callId: z.string().min(1),
  state: z.string().min(1),
});

/** Which kind of hook ran: one that reacts (`observe`), or one that decides (`gate`). */
const hookKind = z.enum(["observe", "gate"]);

/**
 * A hook was invoked (`agent/hooks`): `hookEvent` is the hook event it ran for (`pre_tool_use`), `hookId` the hook. Followed by
 * `hook.completed` or `hook.failed`, never both.
 */
export const AiHookStartedEvent = defineEvent(K.HookStarted, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
});

/** A hook returned: `decision` is what a gate decided (`allow`, `block`, `ask`, `defer`), `null` for an observer. */
export const AiHookCompletedEvent = defineEvent(K.HookCompleted, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
  decision: nullableString,
  elapsedMs: z.number().int().min(0),
});

/**
 * A hook threw, timed out, answered with something that is not a decision, or was refused by a cap. `blocked` is whether its
 * failure policy stopped the call (`closed`); an `open` hook that failed lets it through.
 */
export const AiHookFailedEvent = defineEvent(K.HookFailed, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
  error: z.string(),
  timedOut: z.boolean().default(false),
  blocked: z.boolean().default(false),
  elapsedMs: z.number().int().min(0),
});

// ── schemas, types and the union ────────────────────────────────────────────────

export const AiRequestReceivedEventSchema = AiRequestReceivedEvent.schema;
export const AiRequestRefusedEventSchema = AiRequestRefusedEvent.schema;
export const AiTurnStartedEventSchema = AiTurnStartedEvent.schema;
export const AiTurnEndedEventSchema = AiTurnEndedEvent.schema;
export const AiTurnSuspendedEventSchema = AiTurnSuspendedEvent.schema;
export const AiTurnResumedEventSchema = AiTurnResumedEvent.schema;
export const AiContextBuildingEventSchema = AiContextBuildingEvent.schema;
export const AiContextBuiltEventSchema = AiContextBuiltEvent.schema;
export const AiSkillToolsCheckedEventSchema = AiSkillToolsCheckedEvent.schema;
export const AiModelRequestedEventSchema = AiModelRequestedEvent.schema;
export const AiModelDeltaEventSchema = AiModelDeltaEvent.schema;
export const AiModelGeneratedEventSchema = AiModelGeneratedEvent.schema;
export const AiModelRetryingEventSchema = AiModelRetryingEvent.schema;
export const AiModelFailedEventSchema = AiModelFailedEvent.schema;
export const AiModelCacheMissSuspectedEventSchema = AiModelCacheMissSuspectedEvent.schema;
export const AiMessageAppendedEventSchema = AiMessageAppendedEvent.schema;
export const AiToolCallsRequestedEventSchema = AiToolCallsRequestedEvent.schema;
export const AiToolApprovalRequestedEventSchema = AiToolApprovalRequestedEvent.schema;
export const AiToolApprovalAcceptedEventSchema = AiToolApprovalAcceptedEvent.schema;
export const AiToolApprovalDeniedEventSchema = AiToolApprovalDeniedEvent.schema;
export const AiAskRequestedEventSchema = AiAskRequestedEvent.schema;
export const AiAskAnsweredEventSchema = AiAskAnsweredEvent.schema;
export const AiAskDeclinedEventSchema = AiAskDeclinedEvent.schema;
export const AiAskExpiredEventSchema = AiAskExpiredEvent.schema;
export const AiPermissionRequestedEventSchema = AiPermissionRequestedEvent.schema;
export const AiPermissionApprovedEventSchema = AiPermissionApprovedEvent.schema;
export const AiPermissionDeniedEventSchema = AiPermissionDeniedEvent.schema;
export const AiToolStartedEventSchema = AiToolStartedEvent.schema;
export const AiToolRepairRequestedEventSchema = AiToolRepairRequestedEvent.schema;
export const AiToolRepairedEventSchema = AiToolRepairedEvent.schema;
export const AiToolResultEventSchema = AiToolResultEvent.schema;
export const AiToolRedactedEventSchema = AiToolRedactedEvent.schema;
export const AiToolMockAppliedEventSchema = AiToolMockAppliedEvent.schema;
export const AiGraphEnteredEventSchema = AiGraphEnteredEvent.schema;
export const AiGraphExitedEventSchema = AiGraphExitedEvent.schema;
export const AiGraphRoutedEventSchema = AiGraphRoutedEvent.schema;
export const AiBudgetCheckedEventSchema = AiBudgetCheckedEvent.schema;
export const AiOperationCompletedEventSchema = AiOperationCompletedEvent.schema;
export const AiOperationFailedEventSchema = AiOperationFailedEvent.schema;
export const AiOperationSkippedEventSchema = AiOperationSkippedEvent.schema;
export const AiControlAcceptedEventSchema = AiControlAcceptedEvent.schema;
export const AiControlAppliedEventSchema = AiControlAppliedEvent.schema;
export const AiControlRejectedEventSchema = AiControlRejectedEvent.schema;
export const AiJobStartedEventSchema = AiJobStartedEvent.schema;
export const AiJobSettledEventSchema = AiJobSettledEvent.schema;
export const AiHookStartedEventSchema = AiHookStartedEvent.schema;
export const AiHookCompletedEventSchema = AiHookCompletedEvent.schema;
export const AiHookFailedEventSchema = AiHookFailedEvent.schema;

export type AiRequestReceivedEvent = z.infer<typeof AiRequestReceivedEventSchema>;
export type AiRequestRefusedEvent = z.infer<typeof AiRequestRefusedEventSchema>;
export type AiTurnStartedEvent = z.infer<typeof AiTurnStartedEventSchema>;
export type AiTurnEndedEvent = z.infer<typeof AiTurnEndedEventSchema>;
export type AiTurnSuspendedEvent = z.infer<typeof AiTurnSuspendedEventSchema>;
export type AiTurnResumedEvent = z.infer<typeof AiTurnResumedEventSchema>;
export type AiContextBuildingEvent = z.infer<typeof AiContextBuildingEventSchema>;
export type AiContextBuiltEvent = z.infer<typeof AiContextBuiltEventSchema>;
export type AiSkillToolsCheckedEvent = z.infer<typeof AiSkillToolsCheckedEventSchema>;
export type AiModelRequestedEvent = z.infer<typeof AiModelRequestedEventSchema>;
export type AiModelDeltaEvent = z.infer<typeof AiModelDeltaEventSchema>;
export type AiModelGeneratedEvent = z.infer<typeof AiModelGeneratedEventSchema>;
export type AiModelRetryingEvent = z.infer<typeof AiModelRetryingEventSchema>;
export type AiModelFailedEvent = z.infer<typeof AiModelFailedEventSchema>;
export type AiModelCacheMissSuspectedEvent = z.infer<typeof AiModelCacheMissSuspectedEventSchema>;
export type AiMessageAppendedEvent = z.infer<typeof AiMessageAppendedEventSchema>;
export type AiToolCallsRequestedEvent = z.infer<typeof AiToolCallsRequestedEventSchema>;
export type AiToolApprovalRequestedEvent = z.infer<typeof AiToolApprovalRequestedEventSchema>;
export type AiToolApprovalAcceptedEvent = z.infer<typeof AiToolApprovalAcceptedEventSchema>;
export type AiToolApprovalDeniedEvent = z.infer<typeof AiToolApprovalDeniedEventSchema>;
export type AiAskRequestedEvent = z.infer<typeof AiAskRequestedEventSchema>;
export type AiAskAnsweredEvent = z.infer<typeof AiAskAnsweredEventSchema>;
export type AiAskDeclinedEvent = z.infer<typeof AiAskDeclinedEventSchema>;
export type AiAskExpiredEvent = z.infer<typeof AiAskExpiredEventSchema>;
export type AiPermissionRequestedEvent = z.infer<typeof AiPermissionRequestedEventSchema>;
export type AiPermissionApprovedEvent = z.infer<typeof AiPermissionApprovedEventSchema>;
export type AiPermissionDeniedEvent = z.infer<typeof AiPermissionDeniedEventSchema>;
export type AiToolStartedEvent = z.infer<typeof AiToolStartedEventSchema>;
export type AiToolRepairRequestedEvent = z.infer<typeof AiToolRepairRequestedEventSchema>;
export type AiToolRepairedEvent = z.infer<typeof AiToolRepairedEventSchema>;
export type AiToolResultEvent = z.infer<typeof AiToolResultEventSchema>;
export type AiToolRedactedEvent = z.infer<typeof AiToolRedactedEventSchema>;
export type AiToolMockAppliedEvent = z.infer<typeof AiToolMockAppliedEventSchema>;
export type AiGraphEnteredEvent = z.infer<typeof AiGraphEnteredEventSchema>;
export type AiGraphExitedEvent = z.infer<typeof AiGraphExitedEventSchema>;
export type AiGraphRoutedEvent = z.infer<typeof AiGraphRoutedEventSchema>;
export type AiBudgetCheckedEvent = z.infer<typeof AiBudgetCheckedEventSchema>;
export type AiOperationCompletedEvent = z.infer<typeof AiOperationCompletedEventSchema>;
export type AiOperationFailedEvent = z.infer<typeof AiOperationFailedEventSchema>;
export type AiOperationSkippedEvent = z.infer<typeof AiOperationSkippedEventSchema>;
export type AiControlAcceptedEvent = z.infer<typeof AiControlAcceptedEventSchema>;
export type AiControlAppliedEvent = z.infer<typeof AiControlAppliedEventSchema>;
export type AiControlRejectedEvent = z.infer<typeof AiControlRejectedEventSchema>;
export type AiJobStartedEvent = z.infer<typeof AiJobStartedEventSchema>;
export type AiJobSettledEvent = z.infer<typeof AiJobSettledEventSchema>;
export type AiHookStartedEvent = z.infer<typeof AiHookStartedEventSchema>;
export type AiHookCompletedEvent = z.infer<typeof AiHookCompletedEventSchema>;
export type AiHookFailedEvent = z.infer<typeof AiHookFailedEventSchema>;

/** Any event, dispatched on its `kind`. */
export const AiAgentEventSchema = z.discriminatedUnion("kind", [
  AiRequestReceivedEventSchema,
  AiRequestRefusedEventSchema,
  AiTurnStartedEventSchema,
  AiTurnEndedEventSchema,
  AiTurnSuspendedEventSchema,
  AiTurnResumedEventSchema,
  AiContextBuildingEventSchema,
  AiContextBuiltEventSchema,
  AiSkillToolsCheckedEventSchema,
  AiModelRequestedEventSchema,
  AiModelDeltaEventSchema,
  AiModelGeneratedEventSchema,
  AiModelRetryingEventSchema,
  AiModelFailedEventSchema,
  AiModelCacheMissSuspectedEventSchema,
  AiMessageAppendedEventSchema,
  AiToolCallsRequestedEventSchema,
  AiToolApprovalRequestedEventSchema,
  AiToolApprovalAcceptedEventSchema,
  AiToolApprovalDeniedEventSchema,
  AiAskRequestedEventSchema,
  AiAskAnsweredEventSchema,
  AiAskDeclinedEventSchema,
  AiAskExpiredEventSchema,
  AiPermissionRequestedEventSchema,
  AiPermissionApprovedEventSchema,
  AiPermissionDeniedEventSchema,
  AiToolStartedEventSchema,
  AiToolRepairRequestedEventSchema,
  AiToolRepairedEventSchema,
  AiToolResultEventSchema,
  AiToolRedactedEventSchema,
  AiToolMockAppliedEventSchema,
  AiGraphEnteredEventSchema,
  AiGraphExitedEventSchema,
  AiGraphRoutedEventSchema,
  AiBudgetCheckedEventSchema,
  AiOperationCompletedEventSchema,
  AiOperationFailedEventSchema,
  AiOperationSkippedEventSchema,
  AiControlAcceptedEventSchema,
  AiControlAppliedEventSchema,
  AiControlRejectedEventSchema,
  AiJobStartedEventSchema,
  AiJobSettledEventSchema,
  AiHookStartedEventSchema,
  AiHookCompletedEventSchema,
  AiHookFailedEventSchema,
]);
export type AiAgentEvent = z.infer<typeof AiAgentEventSchema>;

/**
 * Every event of a call's life, whatever the tool: what `onToolEvent` listens to. Derived, so a tool kind added to
 * `AiAgentEventKind` is heard without a second list to forget.
 */
export const TOOL_KINDS: ReadonlySet<AiAgentEventKind> = new Set(
  Object.values(AiAgentEventKind).filter((kind) => kind.startsWith("tool.")),
);

// ── what Python's event methods are ─────────────────────────────────────────────

/** Whether the event is a commit event (awaited by the commit sink first) or an observe one. */
export function aiEventClass(event: AiAgentEvent): AiEventClass {
  return EVENT_CLASS[event.kind];
}

/**
 * The tools this event is about: none for most, the call's for a tool event, the batch's for `tool.calls_requested`. What
 * a subscriber's `tools: [...]` filter matches.
 */
export function aiEventToolNames(event: AiAgentEvent): ReadonlySet<string> {
  if ("calls" in event) {
    return new Set(event.calls.map((call) => call.name));
  }
  if ("call" in event && event.call !== null) {
    return new Set([event.call.name]);
  }
  return new Set();
}

/**
 * The message this event is about, for a kind that is about one: `messageId` is set from it. Tool-call events are about the
 * message that asked for the call.
 */
export function aiEventMessageRef(event: AiAgentEvent): string | null {
  switch (event.kind) {
    case K.ToolApprovalRequested:
    case K.ToolApprovalAccepted:
    case K.ToolApprovalDenied:
    case K.ToolStarted:
    case K.ToolRepaired:
    case K.ToolResult:
    case K.ToolRedacted:
    case K.ToolMockApplied:
      return event.call.sourceMessageId;
    case K.ModelGenerated:
      return event.generation.message.id;
    case K.MessageAppended:
      return event.message.id;
    default:
      return null;
  }
}
