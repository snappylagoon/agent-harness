import { RequestShapeSchema } from "../records/RequestShape";
import { z } from "zod";

import {
  AiAnswerSchema,
  AiApprovalAskSchema,
  AiApprovalDurationSchema,
  AiCallerSchema,
  AiContextMeasurementSchema,
  AiMessageSchema,
  AiQuestionAskSchema,
  AiTurnSchema,
  AiUsageSchema,
} from "@agent-harness/core/Authoring";
import { AiCallErrorSchema } from "@agent-harness/core/Authoring";
import { AiRuntimeUpdateSchema, AiDeltaSchema, AiReasoningEffortSchema } from "@agent-harness/core/Authoring";
import { OperationAttemptSchema, OperationEventKind, OperationRunSchema } from "@agent-harness/core/Authoring";
import { AiMessageSource } from "@agent-harness/protocol/TranscriptMessages";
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
  RuntimeUpdated: "runtime.updated",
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
  OperationStarted: OperationEventKind.Started,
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

export const AI_AGENT_EVENT_KINDS: ReadonlySet<string> = new Set(Object.values(AiAgentEventKind));

export const AiEventClass = { Commit: "commit", Observe: "observe" } as const;
export type AiEventClass = (typeof AiEventClass)[keyof typeof AiEventClass];

const K = AiAgentEventKind;
const COMMIT = AiEventClass.Commit;
const OBSERVE = AiEventClass.Observe;

export const EVENT_CLASS: Readonly<Record<AiAgentEventKind, AiEventClass>> = {
  [K.RequestReceived]: COMMIT,
  [K.RequestRefused]: OBSERVE,
  [K.TurnStarted]: COMMIT,
  [K.TurnEnded]: OBSERVE,
  [K.TurnSuspended]: COMMIT,
  [K.TurnResumed]: COMMIT,
  [K.ContextBuilding]: OBSERVE,
  [K.ContextBuilt]: COMMIT,
  [K.SkillToolsChecked]: OBSERVE,
  [K.ModelRequested]: COMMIT,
  [K.RuntimeUpdated]: COMMIT,
  [K.ModelDelta]: OBSERVE,
  [K.ModelGenerated]: COMMIT,
  [K.ModelRetrying]: OBSERVE,
  [K.ModelFailed]: OBSERVE,
  [K.ModelCacheMissSuspected]: OBSERVE,
  [K.MessageAppended]: COMMIT,
  [K.ToolCallsRequested]: COMMIT,
  [K.ToolApprovalRequested]: COMMIT,
  [K.ToolApprovalAccepted]: COMMIT,
  [K.ToolApprovalDenied]: COMMIT,
  [K.AskRequested]: COMMIT,
  [K.AskAnswered]: COMMIT,
  [K.AskDeclined]: COMMIT,
  [K.AskExpired]: COMMIT,
  [K.PermissionRequested]: COMMIT,
  [K.PermissionApproved]: COMMIT,
  [K.PermissionDenied]: COMMIT,
  [K.ToolStarted]: COMMIT,
  [K.ToolRepairRequested]: COMMIT,
  [K.ToolRepaired]: COMMIT,
  [K.ToolResult]: COMMIT,
  [K.ToolRedacted]: OBSERVE,
  [K.ToolMockApplied]: OBSERVE,
  [K.GraphEntered]: OBSERVE,
  [K.GraphExited]: OBSERVE,
  [K.GraphRouted]: OBSERVE,
  [K.GraphBudgetChecked]: OBSERVE,
  [K.OperationStarted]: OBSERVE,
  [K.OperationCompleted]: COMMIT,
  [K.OperationFailed]: COMMIT,
  [K.OperationSkipped]: COMMIT,
  [K.ControlAccepted]: COMMIT,
  [K.ControlApplied]: COMMIT,
  [K.ControlRejected]: OBSERVE,
  [K.JobStarted]: OBSERVE,
  [K.JobSettled]: OBSERVE,
  [K.HookStarted]: OBSERVE,
  [K.HookCompleted]: OBSERVE,
  [K.HookFailed]: OBSERVE,
};

export const AiRefusalStage = {
  Arguments: "arguments",
  Tools: "tools",
  Settings: "settings",
  History: "history",
  Input: "input",
  Context: "context",
  Routing: "routing",
  Resolutions: "resolutions",
} as const;
export type AiRefusalStage = (typeof AiRefusalStage)[keyof typeof AiRefusalStage];
export const AiRefusalStageSchema = z.enum(AiRefusalStage);

export const AiModelPurpose = {
  Turn: "turn",
  Repair: "repair",
  Route: "route",
} as const;
export type AiModelPurpose = (typeof AiModelPurpose)[keyof typeof AiModelPurpose];
export const AiModelPurposeSchema = z.enum(AiModelPurpose);

export { AiMessageSource };
export const AiMessageSourceSchema = z.enum(AiMessageSource);

export const AiAgentCommandName = {
  Cancel: "cancel",
  Inject: "inject",
  Redirect: "redirect",
} as const;
export type AiAgentCommandName = (typeof AiAgentCommandName)[keyof typeof AiAgentCommandName];
export const AiAgentCommandNameSchema = z.enum(AiAgentCommandName);

export const AiBoundary = {
  Gate: "gate",
  BeforeModel: "before_model",
  AfterNode: "after_node",
} as const;
export type AiBoundary = (typeof AiBoundary)[keyof typeof AiBoundary];
export const AiBoundarySchema = z.enum(AiBoundary);


const EVENT_BASE = {
  id: z.string().min(1),
  agentId: z.string().min(1),
  conversationId: z.string().min(1).nullable().default(null),
  caller: AiCallerSchema.nullable().default(null),
  turnId: z.string().min(1),
  seq: z.number().int().min(1),
  at: z.date(),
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


export const AiRequestReceivedEvent = defineEvent(K.RequestReceived, {
  agent: AiAgentIdentitySchema,
  modelId: z.string(),
  budget: AiLoopBudgetSchema,
  enabled: z.array(z.string()).readonly(),
  userMessageId: z.string(),
  previousId: nullableString,
  metadata: z.record(z.string(), z.string()).default(() => ({})),
  routing: AiGraphRoutingSchema.default(AiGraphRouting.Rules),
  routingModel: nullableString,
  autoApprove: AiToolAccessSchema.nullable().default(null),
  permissions: AiPermissionSettingsSchema.nullable().default(null),
  withheld: z.record(z.string(), z.string()).default(() => ({})),
});

export const AiRequestRefusedEvent = defineEvent(K.RequestRefused, {
  error: AiCallErrorSchema,
  stage: AiRefusalStageSchema,
  modelId: z.string(),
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
  error: AiCallErrorSchema.nullable().default(null),
  cause: AiTurnCauseSchema.nullable().default(null),
});

export const AiTurnSuspendedEvent = defineEvent(K.TurnSuspended, {
  node: nodeName,
  step,
  waiting: z.array(AiWaitingOnSchema).readonly(),
  deadline: z.date().nullable().default(null),
  spend: AiTurnSpendSchema,
});

export const AiTurnResumedEvent = defineEvent(K.TurnResumed, {
  node: nodeName,
  step,
  waitedMs: z.number().int().min(0),
  resolved: z
    .array(z.string())
    .readonly()
    .default(() => []),
});


export const AiContextBuildingEvent = defineEvent(K.ContextBuilding, { step });

export const AiContextBuiltEvent = defineEvent(K.ContextBuilt, {
  step,
  messages: z.number().int(),
  tools: z.array(z.string()).readonly(),
  unavailable: z
    .array(z.string())
    .readonly()
    .default(() => []),
});

export const AiSkillToolsCheckedEvent = defineEvent(K.SkillToolsChecked, {
  skill: z.string(),
  loaded: z.array(z.string()).readonly(),
  unavailable: z.array(z.strictObject({ name: z.string(), why: SkillToolWhySchema }).readonly()).readonly(),
});


export const AiModelRequestedEvent = defineEvent(K.ModelRequested, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  address: z.string(),
  providerId: nullableString,
  wireId: nullableString,
  messageId: nullableString,
  context: ModelInputSchema,
  composition: z
    .array(z.strictObject({ kind: z.string().min(1), name: nullableString, tokens: z.number().int().min(0) }).readonly())
    .readonly()
    .nullable()
    .default(null),
  /** The system parts sent with the call, verbatim, for the stored prompt snapshot. Null when the emitter has none. */
  systemParts: z
    .array(z.strictObject({ kind: z.string().min(1), name: z.string(), text: z.string() }).readonly())
    .readonly()
    .nullable()
    .default(null),
});

export const AiRuntimeUpdatedEvent = defineEvent(K.RuntimeUpdated, {
  update: AiRuntimeUpdateSchema,
  harnessSessionId: z.string().nullable(),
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
  address: nullableString,
  firstTokenMs: z.number().int().min(0).nullable().default(null),
  slotWaitMs: z.number().int().min(0).nullable().default(null),
  /** The latest request's prompt size and reported window when the harness observed them apart from the billed usage. */
  context: AiContextMeasurementSchema.nullable().default(null),
});

export const AiModelRetryingEvent = defineEvent(K.ModelRetrying, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  attempt: z.number().int().min(1),
  delayS: z.number().min(0),
  error: AiCallErrorSchema,
  reason: nullableString,
  maxOutputTokens: z.number().int().nullable().default(null),
  reasoning: AiReasoningEffortSchema.nullable().default(null),
  shrunk: z.record(z.string(), z.number().int()).default(() => ({})),
  shape: RequestShapeSchema.nullable().default(null),
});

export const AiModelFailedEvent = defineEvent(K.ModelFailed, {
  step,
  purpose: AiModelPurposeSchema,
  node: nullableString,
  error: AiCallErrorSchema,
  /** The outline of the refused request (counts and sizes, never content), when the failing call had one. */
  shape: RequestShapeSchema.nullable().default(null),
});

export const AiModelCacheMissSuspectedEvent = defineEvent(K.ModelCacheMissSuspected, {
  step,
  node: nullableString,
  model: z.string(),
  inputTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
});

export const AiMessageAppendedEvent = defineEvent(K.MessageAppended, {
  message: AiMessageSchema,
  index: z.number().int().min(0),
  producedBy: AiMessageSourceSchema,
});


export const AiToolCallsRequestedEvent = defineEvent(K.ToolCallsRequested, {
  step,
  calls: z.array(AiToolCallSchema).readonly(),
});

export const AiToolApprovalRequestedEvent = defineEvent(K.ToolApprovalRequested, {
  call: AiToolCallSchema,
  access: AiToolAccessSchema,
  askId: nullableString,
  accessReason: nullableString,
});

export const AiToolApprovalAcceptedEvent = defineEvent(K.ToolApprovalAccepted, {
  call: AiToolCallSchema,
  decidedBy: z.string().min(1),
  automatic: z.boolean().default(false),
});

export const AiToolApprovalDeniedEvent = defineEvent(K.ToolApprovalDenied, {
  call: AiToolCallSchema,
  decidedBy: z.string().min(1),
  reason: z.string().min(1),
});

const ASK_CALL = AiToolCallSchema.nullable().default(null);

export const AiAskRequestedEvent = defineEvent(K.AskRequested, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  deadline: z.date().nullable().default(null),
});

export const AiAskAnsweredEvent = defineEvent(K.AskAnswered, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  answer: AiAnswerSchema,
});

export const AiAskDeclinedEvent = defineEvent(K.AskDeclined, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  answer: AiAnswerSchema,
});

export const AiAskExpiredEvent = defineEvent(K.AskExpired, {
  ask: AiQuestionAskSchema,
  call: ASK_CALL,
  seconds: z.number(),
});

export const AiPermissionRequestedEvent = defineEvent(K.PermissionRequested, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  deadline: z.date().nullable().default(null),
});

export const AiPermissionApprovedEvent = defineEvent(K.PermissionApproved, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  decidedBy: z.string().min(1),
  duration: AiApprovalDurationSchema,
});

export const AiPermissionDeniedEvent = defineEvent(K.PermissionDenied, {
  ask: AiApprovalAskSchema,
  call: ASK_CALL,
  decidedBy: z.string().min(1),
  reason: z.string().min(1),
});

export const AiToolStartedEvent = defineEvent(K.ToolStarted, { call: AiToolCallSchema });

export const AiToolRepairRequestedEvent = defineEvent(K.ToolRepairRequested, {
  calls: z.array(AiToolCallSchema).readonly(),
  attempt: z.number().int().min(1),
  requestMessageId: z.string().min(1),
});

export const AiToolRepairedEvent = defineEvent(K.ToolRepaired, {
  call: AiToolCallSchema,
  repaired: z.array(z.string()).min(1).readonly(),
  hidden: z.boolean().default(false),
});

export const AiToolResultEvent = defineEvent(K.ToolResult, {
  call: AiToolCallSchema,
  why: nullableString,
});

export const AiToolRedactedEvent = defineEvent(K.ToolRedacted, {
  call: AiToolCallSchema,
  findings: z.record(z.string(), z.number().int()),
});

export const AiToolMockAppliedEvent = defineEvent(K.ToolMockApplied, {
  call: AiToolCallSchema,
  mock: nullableString,
  sequence: z.number().int().min(0),
});


export const AiGraphEnteredEvent = defineEvent(K.GraphEntered, {
  node: nodeName,
  step,
  enteredBy: nullableString,
});

export const AiGraphExitedEvent = defineEvent(K.GraphExited, {
  node: nodeName,
  step,
  outcome: z.string(),
  elapsedMs: z.number().int().min(0).default(0),
});

export const AiGraphRoutedEvent = defineEvent(K.GraphRouted, {
  step,
  fromNode: z.string(),
  edge: z.string(),
  label: z.string(),
  toNode: nullableString,
  ends: AiTurnOutcomeSchema.nullable().default(null),
  condition: nullableString,
  by: z.enum(["rule", "assistant", "default"]).default("rule"),
});

export const AiBudgetRemainingSchema = z
  .strictObject({
    steps: z.number().int().nullable().default(null),
    tokens: z.number().int().nullable().default(null),
    seconds: z.number().nullable().default(null),
    costUsd: AiDecimalSchema.nullable().default(null),
  })
  .readonly();
export type AiBudgetRemaining = z.infer<typeof AiBudgetRemainingSchema>;

export const AiBudgetCheckedEvent = defineEvent(K.GraphBudgetChecked, {
  step,
  remaining: AiBudgetRemainingSchema,
  spent: AiBudgetDimensionSchema.nullable().default(null),
});


const operationRun = {
  node: nodeName,
  run: OperationRunSchema,
  attempts: z.array(OperationAttemptSchema).readonly(),
  error: AiCallErrorSchema.nullable().default(null),
  required: z.boolean().default(false),
};

export const AiOperationStartedEvent = defineEvent(K.OperationStarted, {
  node: nodeName,
  runId: z.string().min(1),
  operation: z.string().min(1),
  trigger: z.string().min(1),
  /** How many calls of this operation start together, for progress. */
  count: z.number().int().min(1).optional(),
});

export const AiOperationCompletedEvent = defineEvent(K.OperationCompleted, operationRun);
export const AiOperationFailedEvent = defineEvent(K.OperationFailed, operationRun);
export const AiOperationSkippedEvent = defineEvent(K.OperationSkipped, operationRun);


export const AiControlAcceptedEvent = defineEvent(K.ControlAccepted, {
  commandId: z.string(),
  command: AiAgentCommandNameSchema,
  by: nullableString,
  ref: nullableString,
});

export const AiControlAppliedEvent = defineEvent(K.ControlApplied, {
  commandId: z.string(),
  command: AiAgentCommandNameSchema,
  atBoundary: AiBoundarySchema,
  by: nullableString,
  ref: nullableString,
});

export const AiControlRejectedEvent = defineEvent(K.ControlRejected, {
  command: AiAgentCommandNameSchema,
  reason: z.string(),
  ref: nullableString,
});

export const AiJobStartedEvent = defineEvent(K.JobStarted, {
  jobId: z.string().min(1),
  tool: z.string().min(1),
  callId: z.string().min(1),
  state: z.string().min(1),
});

export const AiJobSettledEvent = defineEvent(K.JobSettled, {
  jobId: z.string().min(1),
  tool: z.string().min(1),
  callId: z.string().min(1),
  state: z.string().min(1),
});

const hookKind = z.enum(["observe", "gate"]);

export const AiHookStartedEvent = defineEvent(K.HookStarted, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
});

export const AiHookCompletedEvent = defineEvent(K.HookCompleted, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
  decision: nullableString,
  elapsedMs: z.number().int().min(0),
});

export const AiHookFailedEvent = defineEvent(K.HookFailed, {
  hookId: z.string().min(1),
  hookEvent: z.string().min(1),
  hookKind,
  error: z.string(),
  timedOut: z.boolean().default(false),
  blocked: z.boolean().default(false),
  elapsedMs: z.number().int().min(0),
});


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
export const AiOperationStartedEventSchema = AiOperationStartedEvent.schema;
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
export type AiOperationStartedEvent = z.infer<typeof AiOperationStartedEventSchema>;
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
  AiRuntimeUpdatedEvent.schema,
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
  AiOperationStartedEventSchema,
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

export const TOOL_KINDS: ReadonlySet<AiAgentEventKind> = new Set(
  Object.values(AiAgentEventKind).filter((kind) => kind.startsWith("tool.")),
);


export function aiEventClass(event: AiAgentEvent): AiEventClass {
  return EVENT_CLASS[event.kind];
}

export function aiEventToolNames(event: AiAgentEvent): ReadonlySet<string> {
  if ("calls" in event) {
    return new Set(event.calls.map((call) => call.name));
  }
  if ("call" in event && event.call !== null) {
    return new Set([event.call.name]);
  }
  return new Set();
}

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
