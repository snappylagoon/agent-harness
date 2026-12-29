import type { z } from "zod";

import { kindById } from "../ai/Kinds";
import type { AiKind } from "../ai/Kinds";
import { MemoryLabelsMode } from "../MemoryLabels";
import {
  CatalogueOptionsSchema,
  DEFAULT_MEMORY_KINDS,
  GuidanceOptionsSchema,
  MEMORY_VISIBILITY,
  MemoryExtractOptionsSchema,
  MemoryRecallOptionsSchema,
  MemoryResolveOptionsSchema,
  RECALL_SOURCES,
  CompactionOptionsSchema,
  SessionSummaryOptionsSchema,
  TitleOptionsSchema,
  TRIGGER_MODE,
  TurnSummaryOptionsSchema,
  CommitSummaryOptionsSchema,
} from "./Options";
import type { OperationSettings } from "./Settings";


function endpointOf<const I extends AiKind>(id: I): I {
  const row = kindById(id);
  if (row === null) throw new Error(`endpoint kind ${id} is not in the kinds table`);
  return row.id as I;
}

export const ENDPOINT_KINDS = {
  Chat: endpointOf("chat"),
  Decision: endpointOf("decision"),
  Extraction: endpointOf("extraction"),
  Embedding: endpointOf("embedding"),
  Rerank: endpointOf("rerank"),
} as const;
export type EndpointKind = (typeof ENDPOINT_KINDS)[keyof typeof ENDPOINT_KINDS];
export const ENDPOINT_KIND_LIST: readonly EndpointKind[] = Object.values(ENDPOINT_KINDS);
export const IMPLEMENTED_ENDPOINTS: readonly EndpointKind[] = ENDPOINT_KIND_LIST.filter(
  (id) => id !== ENDPOINT_KINDS.Embedding && kindById(id)?.implemented === true,
);

const { Chat, Rerank, Embedding, Decision, Extraction } = ENDPOINT_KINDS;

type Spec<A extends string, O extends string, S extends z.ZodType, P extends string> = {
  readonly aspect: A;
  readonly operation: O;
  readonly prompt?: P;
  readonly endpoints: readonly EndpointKind[];
  readonly defaults: OperationSettings;
  readonly enabled: boolean;
  readonly inherits: boolean;
  readonly options: S;
  readonly optionDefaults: z.output<S>;
};

function entry<const A extends string, const O extends string, S extends z.ZodType, const P extends string = `op_${A}_${O}`>(
  spec: Spec<A, O, S, P>,
) {
  return Object.freeze({
    id: `${spec.aspect}.${spec.operation}` as `${A}.${O}`,
    aspect: spec.aspect,
    operation: spec.operation,
    promptId: (spec.prompt ?? `op_${spec.aspect}_${spec.operation}`) as P,
    endpoints: Object.freeze([...spec.endpoints]),
    defaults: Object.freeze({ ...spec.defaults }),
    enabled: spec.enabled,
    inherits: spec.inherits,
    optionsSchema: spec.options,
    optionDefaults: Object.freeze({ ...(spec.optionDefaults as object) }) as Readonly<z.output<S>>,
  });
}

const STABLE = { maxOutputTokens: 512, temperature: 0.1 } as const;

const ENTRIES = [
  entry({
    aspect: "title",
    operation: "generate",
    endpoints: [Chat, Extraction],
    defaults: { maxOutputTokens: 512 },
    enabled: false,
    inherits: true,
    options: TitleOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "memory",
    operation: "extract",
    endpoints: [Chat, Extraction],
    defaults: { maxOutputTokens: 2048 },
    enabled: false,
    inherits: true,
    options: MemoryExtractOptionsSchema,
    optionDefaults: { kinds: DEFAULT_MEMORY_KINDS, visibility: MEMORY_VISIBILITY.Session, labels: { mode: MemoryLabelsMode.Create } },
  }),
  entry({
    aspect: "memory",
    operation: "recall",
    endpoints: [Rerank, Embedding, Decision, Chat],
    defaults: STABLE,
    enabled: false,
    inherits: false,
    options: MemoryRecallOptionsSchema,
    optionDefaults: { judge: true, sources: RECALL_SOURCES.Session, candidates: 20, max_items: 8, max_tokens: 1500 },
  }),
  entry({
    aspect: "memory",
    operation: "resolve",
    endpoints: [Decision, Chat],
    defaults: STABLE,
    enabled: true,
    inherits: false,
    options: MemoryResolveOptionsSchema,
    optionDefaults: { same_above: 0.96, ask_above: 0.5, candidates: 5 },
  }),
  entry({
    aspect: "decisions",
    operation: "decide",
    endpoints: [Decision, Chat],
    defaults: STABLE,
    enabled: true,
    inherits: true,
    options: GuidanceOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "decisions",
    operation: "classify",
    endpoints: [Decision, Chat],
    defaults: STABLE,
    enabled: true,
    inherits: true,
    options: GuidanceOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "permission",
    operation: "check",
    prompt: "op_decide",
    endpoints: [Decision, Chat],
    defaults: STABLE,
    enabled: true,
    inherits: true,
    options: GuidanceOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "summaries",
    operation: "session",
    endpoints: [Chat],
    defaults: {},
    enabled: false,
    inherits: true,
    options: SessionSummaryOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "compaction",
    operation: "context",
    prompt: "op_summaries_session",
    endpoints: [Chat],
    defaults: {},
    enabled: true,
    inherits: true,
    options: CompactionOptionsSchema,
    optionDefaults: {
      replay_history: false,
      trigger_mode: TRIGGER_MODE.Window,
      trigger_ratio: 0.95,
      recent_tokens: 8_000,
      long_turn_tokens: 8_000,
      block_max_tokens: 4_000,
      // Read by the compaction graph until it moves to the options above.
      over_ratio: 0.7,
      keep_recent_turns: 2,
      keep_recent_batches: 3,
    },
  }),
  entry({
    aspect: "summaries",
    operation: "turn",
    endpoints: [Chat],
    defaults: {},
    enabled: true,
    inherits: false,
    options: TurnSummaryOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "summaries",
    operation: "commit",
    endpoints: [Chat],
    defaults: STABLE,
    enabled: true,
    inherits: true,
    options: CommitSummaryOptionsSchema,
    optionDefaults: {},
  }),
  entry({
    aspect: "catalogue",
    operation: "select",
    endpoints: [Rerank, Decision, Chat],
    defaults: STABLE,
    enabled: true,
    inherits: true,
    options: CatalogueOptionsSchema,
    optionDefaults: { recent: 6, recent_chars: 500, max_picks: 5, skip_when_at_most: 0 },
  }),
] as const;

type Entry = (typeof ENTRIES)[number];

export const OPERATIONS = Object.freeze(Object.fromEntries(ENTRIES.map((operation) => [operation.id, operation]))) as {
  readonly [E in Entry as E["id"]]: E;
};
export type OperationId = keyof typeof OPERATIONS;
export const OPERATION_IDS = Object.freeze(ENTRIES.map((operation) => operation.id)) as readonly OperationId[];

export const ASPECT_IDS = ["title", "memory", "decisions", "permission", "summaries", "compaction", "catalogue"] as const;
export type AspectId = (typeof ASPECT_IDS)[number];

const aspectOptions = {
  title: TitleOptionsSchema,
  memory: MemoryExtractOptionsSchema,
  decisions: GuidanceOptionsSchema,
  permission: GuidanceOptionsSchema,
  summaries: SessionSummaryOptionsSchema,
  compaction: CompactionOptionsSchema,
  catalogue: CatalogueOptionsSchema,
} as const satisfies Record<AspectId, z.ZodType>;

export const ASPECTS = Object.freeze(
  Object.fromEntries(
    ASPECT_IDS.map((id) => [id, { id, options: aspectOptions[id], operations: ENTRIES.filter((operation) => operation.aspect === id).map((operation) => operation.operation) }]),
  ),
) as unknown as {
  readonly [A in AspectId]: { readonly id: A; readonly options: (typeof aspectOptions)[A]; readonly operations: readonly OperationNameOf<A>[] };
};

export type OperationNameOf<A extends AspectId> = Extract<Entry, { readonly aspect: A }>["operation"];

export function isOperationId(value: unknown): value is OperationId {
  return typeof value === "string" && Object.hasOwn(OPERATIONS, value);
}

export function isAspectId(value: unknown): value is AspectId {
  return typeof value === "string" && (ASPECT_IDS as readonly string[]).includes(value);
}

export function operationPromptId<I extends OperationId>(id: I): (typeof OPERATIONS)[I]["promptId"] {
  return OPERATIONS[id].promptId;
}

export function operationIdOf(aspect: string, operation: string): OperationId | null {
  const id = `${aspect}.${operation}`;
  return isOperationId(id) ? id : null;
}

export function operationsOfAspect(aspect: AspectId): readonly OperationId[] {
  return OPERATION_IDS.filter((id) => OPERATIONS[id].aspect === aspect);
}

export const OPERATION_PROMPT_IDS = Object.freeze([...new Set(ENTRIES.map((operation) => operation.promptId))]) as readonly OperationPromptId[];
export type OperationPromptId = Entry["promptId"];

export type OperationOptions<I extends OperationId> = z.infer<(typeof OPERATIONS)[I]["optionsSchema"]>;
