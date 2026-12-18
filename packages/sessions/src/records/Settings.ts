import { isAbsolute } from "node:path";
import { z } from "zod";

import { AiAgentConfigSchema, OPERATIONS_MERGE_RULES, OperationsSettingsSchema, operationSettings } from "@agent-harness/agent";
import { AGENT_CONFIG_MERGE_RULES } from "@agent-harness/agent/records/AgentConfig";
import { DEFAULT_MEMORY_KINDS, HISTORY_STRATEGY, OPERATIONS, DelegationReviewMode, HistoryStrategySchema, MemoryLabelsMode, MemoryLabelsModeSchema, MemoryVisibilitySchema, RecallSourcesSchema } from "@agent-harness/core";
import type { HistoryStrategy as HistoryStrategyValue, MemoryVisibility, RecallSources } from "@agent-harness/core";
import { merged, sparseObject } from "@agent-harness/core/Base";
import type { MergeRules } from "@agent-harness/core/Base";
import type { Init } from "./Init";

/**
 * The session's settings: one sparse document, the runtime of a type, and the layer that stores them.
 *
 * `SessionConfig` is everything a layer can set. It holds the loop's own `AiAgentConfig` as one part (`agent`), the
 * settings that belong to the type's *session graph* (`graph`), and the session's own common settings beside them, so a
 * new setting is one more field here and no migration. **It is sparse: a field a layer leaves out means "inherit".**
 * `null` is never a value, only "left out", so a layer never clears a setting by naming it; it resets by being replaced.
 *
 * A session type defines how its sessions run an agent. That is its `SessionRuntime`: which **session graph** (a
 * registered kind: `chat`, `evaluation`, `operation` ...) and which **harness** runs the loop. The runtime is the type's
 * alone. What a session graph reads is `config.graph`; which of its groups a kind allows is the kind's.
 *
 * A session runs with its type's layer and its own `SessionSettings` over it (`effectiveSessionConfig`); the loop merges a call's own settings over `effective.agent` (the loop's own
 * field-by-field merge). Only `effective.agent` goes to the loop; the session flow reads the rest itself.
 *
 * A layer is a key, that document and who wrote it; the type's layer also holds the runtime. Layers are append-only: a change is a new `version`, so a
 * turn's `typeSettingsVersion` names exactly what it ran with.
 */

// ── the runtime: what a session type runs ───────────────────────────────────────────────────────────────────────────

/**
 * How a type's sessions run an agent: the session graph they are (a registered kind) and who runs the loop. A harness
 * left out is the agent definition's own, and `internal` when it has none. A session may lay its own harness over the type's (`SessionConfig.harness`); the session graph stays the type's alone.
 *
 * The harness is a name, and the harness registry is what says which names a deployment has: each harness reports its
 * own name, so this is not a second list of them.
 */
export const SessionRuntimeSchema = z
  .strictObject({
    /** A kind registered in `sessions/graphs`. */
    graph: z.string().min(1),
    /** A name in the harness registry; checked when a type's settings are written. */
    harness: z.string().min(1).nullable().default(null),
  })
  .readonly();
export type SessionRuntime = z.infer<typeof SessionRuntimeSchema>;
export type SessionRuntimeInput = z.input<typeof SessionRuntimeSchema>;

// ── what a session graph reads ──────────────────────────────────────────────────────────────────────────────────────

/**
 * What the operations of a session read now sits under `operations` (`OperationsSettingsSchema`: one group per aspect, from
 * the table in core); these are the names the session side re-exports so a caller imports them from one place.
 */
export const HistoryStrategy = HISTORY_STRATEGY;
export type HistoryStrategy = HistoryStrategyValue;
export { DEFAULT_MEMORY_KINDS, HistoryStrategySchema, MemoryVisibilitySchema, RecallSourcesSchema };
export type { MemoryVisibility, RecallSources };

/** What the model may do with labels when it extracts a fact (docs/MEMORY.md, "Labels"); the default is `create`. */
export { MemoryLabelsMode, MemoryLabelsModeSchema };
export const DEFAULT_MEMORY_LABELS: MemoryLabelsMode = MemoryLabelsMode.Create;

/**
 * The groups a session graph may read besides the operations. None today: every setting a graph used to read (title,
 * memory, turn summary, compaction, history, the catalogue check) is an operation setting, in `operations`. The group stays
 * so a kind with a setting of its own is one more field here and an allow-list (`sessions/graphs`).
 */
export const SessionGraphSettingsSchema = sparseObject({}).readonly();
export type SessionGraphSettings = z.infer<typeof SessionGraphSettingsSchema>;

// ── the settings every session has ──────────────────────────────────────────────────────────────────────────────────

export const SessionInstructionsSettingsSchema = sparseObject({
  /** Added to the agent's, after the pinned prompt. */
  text: z.string().min(1).optional(),
}).readonly();

/** What a whole session may spend, apart from the loop's own budget for one turn. */
export const SessionLimitsSettingsSchema = sparseObject({
  /** Every turn of the session, on any branch. */
  maxTurns: z.number().int().min(1).optional(),
  maxTotalTokens: z.number().int().min(1).optional(),
  maxCostUsd: z.number().gt(0).optional(),
  /** One model call's; the model card's is harder. */
  maxOutputTokens: z.number().int().min(1).max(128_000).optional(),
  /** Background delegates running at once in the chat; the rest wait. Unset: `DEFAULT_MAX_RUNNING_DELEGATES` (3) at the host. */
  maxRunningDelegates: z.number().int().min(1).optional(),
}).readonly();

/** What happens to a message that arrives while the session is busy. It is queued, not refused; these bound the queue. */
export const SessionQueueSettingsSchema = sparseObject({
  /** Waiting requests; past it the newest is refused (`queue_full`). Unset: 20. */
  maxDepth: z.number().int().min(1).optional(),
  /** How long a request waits before it expires. Unset: a day. */
  ttlSeconds: z.number().gt(0).optional(),
  /** Consecutive messages of one author become one turn. Unset: true. */
  coalesce: z.boolean().optional(),
  /** How long an edit lease on a queued message lasts without a renewal; the drain is held meanwhile. Unset: 120. */
  editLeaseSeconds: z.number().gt(0).optional(),
}).readonly();

export const DEFAULT_QUEUE_DEPTH = 20;
export const DEFAULT_QUEUE_TTL_SECONDS = 86_400.0;
export const DEFAULT_QUEUE_EDIT_LEASE_SECONDS = 120;

/**
 * Which commands (`/name`, docs/COMMANDS.md) this session offers. `enabled` and `disabled` hold names or patterns (`*` matches any run of
 * characters: `git:*`); a name is on when `enabled` matches it (unset: all) and `disabled` does not. A session may not turn on what its type
 * turned off unless the caller configures types (`SettingsGuard.ts`). `workspace` allows the commands of the session's working folder
 * (`<workspace>/.commands`), which are untrusted content: unset is off.
 */
export const SessionCommandsSettingsSchema = sparseObject({
  enabled: z.array(z.string().min(1)).readonly().optional(),
  disabled: z.array(z.string().min(1)).readonly().optional(),
  workspace: z.boolean().optional(),
}).readonly();
export type SessionCommandsSettings = z.infer<typeof SessionCommandsSettingsSchema>;

/** What the commands settings say when no layer does: every command, none of a working folder. */
export const DEFAULT_COMMANDS_ENABLED: readonly string[] = ["*"];
export const DEFAULT_COMMANDS_DISABLED: readonly string[] = [];
export const DEFAULT_COMMANDS_WORKSPACE = false;

/**
 * Which host turn notes this session gets: `environment`, `git`, `user`. The folders and project notes are not part of it. Unset means the
 * default (the host's `DEFAULT_NOTES_ENABLED`); an empty list means none.
 */
export const SessionNotesSettingsSchema = sparseObject({
  enabled: z.array(z.string().min(1)).readonly().optional(),
  /** The name and email the user note tells instead of git config; an unset field falls back to git config. */
  user: sparseObject({
    name: z.string().optional(),
    email: z.string().optional(),
  })
    .readonly()
    .optional(),
}).readonly();
export type SessionNotesSettings = z.infer<typeof SessionNotesSettingsSchema>;

export const SessionFeedbackSettingsSchema = sparseObject({
  /** Whether turns and messages of this session can be rated. */
  collect: z.boolean().optional(),
}).readonly();

/**
 * What a session may attach (docs/FILES.md). All four only narrow: a session type may narrow what the code default allows, a
 * call may narrow what the type allows, and a layer that asks for more than the one below it is read as the one below
 * (`filesPolicy`). Unset values are `FILES_DEFAULTS`.
 */
export const SessionFilesSettingsSchema = sparseObject({
  /** The most one file may hold, in bytes. */
  maxBytes: z.number().int().min(1).optional(),
  /** The most files one session may keep. */
  maxPerSession: z.number().int().min(1).optional(),
  /** Media types or type prefixes (`image/*`) a file may have; unset allows every type. */
  allowedTypes: z.array(z.string().min(1)).readonly().optional(),
  /** Whether attached documents are extracted into text units and searched (docs/FILES.md, "Ingestion"). Only `false` has an effect: a layer cannot turn it on. */
  ingest: z.boolean().optional(),
}).readonly();
export type SessionFilesSettings = z.infer<typeof SessionFilesSettingsSchema>;

/** Folders the session may read besides its own (a project's reference folders). A layer's list replaces the one below. */
export const SessionReferencesSettingsSchema = sparseObject({
  /** Absolute paths. */
  paths: z.array(z.string().min(1)).readonly().optional(),
}).readonly();
export type SessionReferencesSettings = z.infer<typeof SessionReferencesSettingsSchema>;

/** The reference paths of a config: absolute ones only, each once, in order. Relative or empty entries are dropped. */
export function referencePathsOf(config: SessionConfig): readonly string[] {
  const seen = new Set<string>();
  for (const path of config.references?.paths ?? []) {
    if (path !== "" && isAbsolute(path)) {
      seen.add(path);
    }
  }
  return [...seen];
}

/** How a finished task is reviewed. Unset: `off`, because today a finished task waits in `in_review` for a person. */
export const SessionDelegationSettingsSchema = sparseObject({
  review: z.enum(DelegationReviewMode).optional(),
}).readonly();

export const SessionConfigSchema = sparseObject({
  /**
   * Who runs the session's loop: a name in the harness registry (checked when the layer is written: `unknown_harness`),
   * laid over the type's `runtime.harness` and the agent definition's own. Precedence: session > type runtime > agent
   * definition > `internal`. The session graph stays the type's alone. A type's own layer does not set it (it has `runtime.harness`).
   */
  harness: z.string().min(1).optional(),
  /** The loop's own, unchanged. */
  agent: AiAgentConfigSchema.optional(),
  /** What the type's session graph reads besides the operations. */
  graph: SessionGraphSettingsSchema.optional(),
  /** The side calls around the conversation, one group per aspect (the table in core); a layer sets only what it means to. */
  operations: OperationsSettingsSchema.optional(),
  instructions: SessionInstructionsSettingsSchema.optional(),
  limits: SessionLimitsSettingsSchema.optional(),
  feedback: SessionFeedbackSettingsSchema.optional(),
  queue: SessionQueueSettingsSchema.optional(),
  commands: SessionCommandsSettingsSchema.optional(),
  notes: SessionNotesSettingsSchema.optional(),
  files: SessionFilesSettingsSchema.optional(),
  references: SessionReferencesSettingsSchema.optional(),
  delegation: SessionDelegationSettingsSchema.optional(),
}).readonly();
export type SessionConfig = z.infer<typeof SessionConfigSchema>;

/** How a layer merges the config: every group field by field; the prompt's `inputs` key by key; the agent's own rules. */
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
    notes: {},
    files: {},
    references: {},
    delegation: {},
  },
};

/** The config with the fields `over` sets, group by group and field by field. */
export function sessionConfigOverriddenBy(base: SessionConfig, over: SessionConfig | null | undefined): SessionConfig {
  return over === null || over === undefined ? base : merged(base, over, SESSION_CONFIG_MERGE_RULES);
}

export function sessionConfigCollectsFeedback(config: SessionConfig): boolean {
  return config.feedback?.collect === true;
}

/**
 * What a stored layer carries: the one base shape of every layer, the type's and the session's alike. `config` is a
 * `SessionConfig` (the single definition of what a layer can set); a layer adds only what is its own (the type's `runtime`).
 */
export type SettingsLayer = {
  /** Sparse: only what this layer sets. */
  config: SessionConfig;
  createdAt: Date | null;
  createdBy: string | null;
};

const LAYER_DEFAULTS = { createdAt: null, createdBy: null } as const;

/** The type's layer: what every session of a type starts from, and how they run. */
export type SessionTypeSettings = SettingsLayer & {
  sessionType: string;
  version: number;
  /** null until the type says which session graph its sessions are. */
  runtime: SessionRuntime | null;
};

/**
 * A session's own layer, over its type's: the same sparse `SessionConfig`, and nothing else. It holds no `runtime`: a session
 * cannot change the session graph or the harness its type chose, because they decide how the session's history was made.
 * Versions are append-only like the type's, so a turn names the exact layer it ran on.
 */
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

/** The label mode a config says: `operations.memory.options.labels.mode`, else `create`. */
export function memoryLabelsMode(config: SessionConfig): MemoryLabelsMode {
  return operationSettings(config.operations, OPERATIONS["memory.extract"].id).options.labels?.mode ?? DEFAULT_MEMORY_LABELS;
}
