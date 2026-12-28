import { isAbsolute } from "node:path";
import { z } from "zod";

import { AiAgentConfigSchema, OPERATIONS_MERGE_RULES, OperationsSettingsSchema, operationSettings } from "@agent-harness/agent";
import { AGENT_CONFIG_MERGE_RULES } from "@agent-harness/agent/records/AgentConfig";
import { DEFAULT_MEMORY_KINDS, HISTORY_STRATEGY, OPERATIONS, AssignmentReviewMode, HistoryStrategySchema, MemoryLabelsMode, MemoryLabelsModeSchema, MemoryVisibilitySchema, RecallSourcesSchema } from "@agent-harness/core";
import type { HistoryStrategy as HistoryStrategyValue, MemoryVisibility, RecallSources } from "@agent-harness/core";
import { merged, sparseObject } from "@agent-harness/core/Authoring";
import type { MergeRules } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";



export const SessionRuntimeSchema = z
  .strictObject({
    graph: z.string().min(1),
    harness: z.string().min(1).nullable().default(null),
  })
  .readonly();
export type SessionRuntime = z.infer<typeof SessionRuntimeSchema>;
export type SessionRuntimeInput = z.input<typeof SessionRuntimeSchema>;


export const HistoryStrategy = HISTORY_STRATEGY;
export type HistoryStrategy = HistoryStrategyValue;
export { DEFAULT_MEMORY_KINDS, HistoryStrategySchema, MemoryVisibilitySchema, RecallSourcesSchema };
export type { MemoryVisibility, RecallSources };

export { MemoryLabelsMode, MemoryLabelsModeSchema };
export const DEFAULT_MEMORY_LABELS: MemoryLabelsMode = MemoryLabelsMode.Create;

export const SessionGraphSettingsSchema = sparseObject({}).readonly();
export type SessionGraphSettings = z.infer<typeof SessionGraphSettingsSchema>;


export const SessionInstructionsSettingsSchema = sparseObject({
  text: z.string().min(1).optional(),
}).readonly();

export const SessionLimitsSettingsSchema = sparseObject({
  maxTurns: z.number().int().min(1).optional(),
  maxTotalTokens: z.number().int().min(1).optional(),
  maxCostUsd: z.number().gt(0).optional(),
  maxOutputTokens: z.number().int().min(1).max(128_000).optional(),
  maxRunningSubagents: z.number().int().min(1).optional(),
  /** @deprecated Read compatibility for stored settings. */
  maxRunningDelegates: z.number().int().min(1).optional(),
}).readonly();

export const SessionQueueSettingsSchema = sparseObject({
  maxDepth: z.number().int().min(1).optional(),
  ttlSeconds: z.number().gt(0).optional(),
  coalesce: z.boolean().optional(),
  editLeaseSeconds: z.number().gt(0).optional(),
}).readonly();

export const DEFAULT_QUEUE_DEPTH = 20;
/** Each queued message is its own turn; `queue.coalesce: true` opts a session into merging them. */
export const DEFAULT_QUEUE_COALESCE = false;
export const DEFAULT_QUEUE_TTL_SECONDS = 86_400.0;
export const DEFAULT_QUEUE_EDIT_LEASE_SECONDS = 120;

export const SessionCommandsSettingsSchema = sparseObject({
  enabled: z.array(z.string().min(1)).readonly().optional(),
  disabled: z.array(z.string().min(1)).readonly().optional(),
  workspace: z.boolean().optional(),
}).readonly();
export type SessionCommandsSettings = z.infer<typeof SessionCommandsSettingsSchema>;

export const SessionUserPromptsSettingsSchema = sparseObject({
  enabled: z.array(z.string().min(1)).readonly().optional(),
  disabled: z.array(z.string().min(1)).readonly().optional(),
  workspace: z.boolean().optional(),
}).readonly();
export type SessionUserPromptsSettings = z.infer<typeof SessionUserPromptsSettingsSchema>;

export const DEFAULT_COMMANDS_ENABLED: readonly string[] = ["*"];
export const DEFAULT_COMMANDS_DISABLED: readonly string[] = [];
export const DEFAULT_COMMANDS_WORKSPACE = false;

export const DEFAULT_USER_PROMPTS_ENABLED: readonly string[] = ["*"];
export const DEFAULT_USER_PROMPTS_DISABLED: readonly string[] = [];
export const DEFAULT_USER_PROMPTS_WORKSPACE = false;

export const SessionNotesSettingsSchema = sparseObject({
  enabled: z.array(z.string().min(1)).readonly().optional(),
  user: sparseObject({
    name: z.string().optional(),
    email: z.string().optional(),
  })
    .readonly()
    .optional(),
}).readonly();
export type SessionNotesSettings = z.infer<typeof SessionNotesSettingsSchema>;

export const SessionFeedbackSettingsSchema = sparseObject({
  collect: z.boolean().optional(),
}).readonly();

export const SessionFilesSettingsSchema = sparseObject({
  maxBytes: z.number().int().min(1).optional(),
  maxPerSession: z.number().int().min(1).optional(),
  allowedTypes: z.array(z.string().min(1)).readonly().optional(),
  ingest: z.boolean().optional(),
}).readonly();
export type SessionFilesSettings = z.infer<typeof SessionFilesSettingsSchema>;

export const SessionReferencesSettingsSchema = sparseObject({
  paths: z.array(z.string().min(1)).readonly().optional(),
}).readonly();
export type SessionReferencesSettings = z.infer<typeof SessionReferencesSettingsSchema>;

export function referencePathsOf(config: SessionConfig): readonly string[] {
  const seen = new Set<string>();
  for (const path of config.references?.paths ?? []) {
    if (path !== "" && isAbsolute(path)) {
      seen.add(path);
    }
  }
  return [...seen];
}

export const SessionAssignmentSettingsSchema = sparseObject({
  review: z.enum(AssignmentReviewMode).optional(),
}).readonly();

export const SessionConfigSchema = sparseObject({
  harness: z.string().min(1).optional(),
  agent: AiAgentConfigSchema.optional(),
  graph: SessionGraphSettingsSchema.optional(),
  operations: OperationsSettingsSchema.optional(),
  instructions: SessionInstructionsSettingsSchema.optional(),
  limits: SessionLimitsSettingsSchema.optional(),
  feedback: SessionFeedbackSettingsSchema.optional(),
  queue: SessionQueueSettingsSchema.optional(),
  commands: SessionCommandsSettingsSchema.optional(),
  userPrompts: SessionUserPromptsSettingsSchema.optional(),
  notes: SessionNotesSettingsSchema.optional(),
  files: SessionFilesSettingsSchema.optional(),
  references: SessionReferencesSettingsSchema.optional(),
  assignment: SessionAssignmentSettingsSchema.optional(),
  /** @deprecated Read compatibility for stored settings. */
  delegation: SessionAssignmentSettingsSchema.optional(),
}).readonly();
export type SessionConfig = z.infer<typeof SessionConfigSchema>;

export const SESSION_CONFIG_MERGE_RULES: MergeRules = {
  groups: {
    agent: AGENT_CONFIG_MERGE_RULES,
    graph: {},
    operations: OPERATIONS_MERGE_RULES,
    instructions: {},
    limits: {},
    feedback: {},
    queue: {},
    commands: {},
    userPrompts: {},
    notes: {},
    files: {},
    references: {},
    assignment: {},
    delegation: {},
  },
};

export function sessionConfigOverriddenBy(base: SessionConfig, over: SessionConfig | null | undefined): SessionConfig {
  const normalized = assignmentSettingsOf(base);
  return over === null || over === undefined ? normalized : merged(normalized, assignmentSettingsOf(over), SESSION_CONFIG_MERGE_RULES);
}

export function sessionConfigCollectsFeedback(config: SessionConfig): boolean {
  return config.feedback?.collect === true;
}

export type SettingsLayer = {
  config: SessionConfig;
  createdAt: Date | null;
  createdBy: string | null;
};

const LAYER_DEFAULTS = { createdAt: null, createdBy: null } as const;

export type SessionTypeSettings = SettingsLayer & {
  sessionType: string;
  version: number;
  runtime: SessionRuntime | null;
};

export type SessionSettings = SettingsLayer & {
  sessionId: string;
  version: number;
};

export function newSessionSettings(init: Init<SessionSettings, "config" | "sessionId" | "version">): SessionSettings {
  return { ...LAYER_DEFAULTS, ...init };
}

export function newSessionTypeSettings(
  init: Init<SessionTypeSettings, "config" | "sessionType" | "version">,
): SessionTypeSettings {
  return { ...LAYER_DEFAULTS, runtime: null, ...init };
}

export function memoryLabelsMode(config: SessionConfig): MemoryLabelsMode {
  return operationSettings(config.operations, OPERATIONS["memory.extract"].id).options.labels?.mode ?? DEFAULT_MEMORY_LABELS;
}

export { SessionAssignmentSettingsSchema as SessionDelegationSettingsSchema };

/** Normalize each layer before merging so a legacy override still wins over a canonical base. */
export function assignmentSettingsOf(config: SessionConfig): SessionConfig {
  const review = config.assignment?.review ?? config.delegation?.review;
  const maxRunningSubagents = config.limits?.maxRunningSubagents ?? config.limits?.maxRunningDelegates;
  return {
    ...config,
    ...(review === undefined ? {} : { assignment: { ...config.assignment, review }, delegation: { ...config.delegation, review } }),
    ...(maxRunningSubagents === undefined ? {} : { limits: { ...config.limits, maxRunningSubagents, maxRunningDelegates: maxRunningSubagents } }),
  };
}
