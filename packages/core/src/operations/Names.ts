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
  SessionSummaryOptionsSchema,
  TitleOptionsSchema,
  TurnSummaryOptionsSchema,
} from "./Options";
import type { OperationSettings } from "./Settings";

/**
 * The operations' table: the one home of their ids, aspects, prompts, allowed endpoints, defaults and option schemas.
 *
 * An operation is one side call around the conversation. It belongs to an **aspect** (a part of the session that may be
 * configured on its own: `title`, `memory`, `decisions`, `permission`, `summaries`, `catalogue`) and has an id
 * `<aspect>.<operation>` in snake_case. The id is also its name on the wire, in events and in the usage ledger (its
 * purpose), and the id of the prompt it reads is `op_<aspect>_<operation>` unless the entry names another (`prompt`). Any
 * other file takes all of it from here; `tests/guards/LiteralGuards.test.ts` fails on a literal outside this file.
 */

/** The id of a row of the kinds table (`ai/Kinds.ts`): the value of an endpoint kind is read from the table, never written twice. */
function endpointOf<const I extends AiKind>(id: I): I {
  const row = kindById(id);
  if (row === null) throw new Error(`endpoint kind ${id} is not in the kinds table`);
  return row.id as I;
}

/**
 * The kinds of endpoint an operation may run on: ids of the kinds table (`packages/core/src/ai/Kinds.ts`, the one home of
 * the kind ids). `embedding` is declared so a configuration can name it later; the others have an executor port.
 */
export const ENDPOINT_KINDS = {
  Chat: endpointOf("chat"),
  Decision: endpointOf("decision"),
  Extraction: endpointOf("extraction"),
  Embedding: endpointOf("embedding"),
  Rerank: endpointOf("rerank"),
} as const;
export type EndpointKind = (typeof ENDPOINT_KINDS)[keyof typeof ENDPOINT_KINDS];
export const ENDPOINT_KIND_LIST: readonly EndpointKind[] = Object.values(ENDPOINT_KINDS);
/** The endpoint kinds a call can run on now: those whose row is implemented and that an executor serves (chat, decision, rerank, extraction); `embedding` is not wired to an operation. */
export const IMPLEMENTED_ENDPOINTS: readonly EndpointKind[] = ENDPOINT_KIND_LIST.filter(
  (id) => id !== ENDPOINT_KINDS.Embedding && kindById(id)?.implemented === true,
);

const { Chat, Rerank, Embedding, Decision, Extraction } = ENDPOINT_KINDS;

type Spec<A extends string, O extends string, S extends z.ZodType, P extends string> = {
  readonly aspect: A;
  readonly operation: O;
  /** The prompt's id when it is not `op_<aspect>_<operation>`. */
  readonly prompt?: P;
  readonly endpoints: readonly EndpointKind[];
  /** The text knobs the call starts from (a caller's setting replaces one outright). */
  readonly defaults: OperationSettings;
  /** Whether the operation runs when no layer says. */
  readonly enabled: boolean;
  /** The aspect's `options` also apply to this operation (the rest reach it only through `operations.<operation>.options`). */
  readonly inherits: boolean;
  readonly options: S;
  /** The option values in force when no layer sets them. */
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

// Low, never 0: Bedrock refuses a temperature of exactly 0 for the current Claude models.
const STABLE = { maxOutputTokens: 512, temperature: 0.1 } as const;

const ENTRIES = [
  entry({
    aspect: "title",
    operation: "generate",
    endpoints: [Chat, Extraction],
    // The answer is a small JSON object, so even a title needs room beyond its words.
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
    // Cosines of Titan v2 (1024 dimensions) document vectors, measured with `scripts/local/memory_thresholds.py`
    // (deduplication.md, Decided): only near-verbatim restatements join unasked; every paraphrase and update measured was above 0.5.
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
    // The permission check reads the decide prompt: the sharing is data here, not a mapper's quirk.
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
    // A summary's output cap is not a constant: it follows the summary's budget (`outputTokensFor`, Budget.ts).
    defaults: {},
    enabled: false,
    inherits: true,
    options: SessionSummaryOptionsSchema,
    optionDefaults: { over_ratio: 0.7, summarize_over_tokens: 120_000, keep_recent_turns: 2, keep_recent_batches: 3 },
  }),
  entry({
    aspect: "summaries",
    operation: "turn",
    endpoints: [Chat],
    defaults: {},
    enabled: false,
    inherits: false,
    options: TurnSummaryOptionsSchema,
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
    optionDefaults: { recent: 6, recent_chars: 500, max_picks: 5 },
  }),
] as const;

type Entry = (typeof ENTRIES)[number];

/** Each operation by its id (`title.generate`). */
export const OPERATIONS = Object.freeze(Object.fromEntries(ENTRIES.map((operation) => [operation.id, operation]))) as {
  readonly [E in Entry as E["id"]]: E;
};
export type OperationId = keyof typeof OPERATIONS;
export const OPERATION_IDS = Object.freeze(ENTRIES.map((operation) => operation.id)) as readonly OperationId[];

/** The six aspects, in the order the table lists them. */
export const ASPECT_IDS = ["title", "memory", "decisions", "permission", "summaries", "catalogue"] as const;
export type AspectId = (typeof ASPECT_IDS)[number];

const aspectOptions = {
  title: TitleOptionsSchema,
  memory: MemoryExtractOptionsSchema,
  decisions: GuidanceOptionsSchema,
  permission: GuidanceOptionsSchema,
  summaries: SessionSummaryOptionsSchema,
  catalogue: CatalogueOptionsSchema,
} as const satisfies Record<AspectId, z.ZodType>;

/** An aspect: the options its settings carry, and its operations by their short names (`generate`, `recall` ...). */
export const ASPECTS = Object.freeze(
  Object.fromEntries(
    ASPECT_IDS.map((id) => [id, { id, options: aspectOptions[id], operations: ENTRIES.filter((operation) => operation.aspect === id).map((operation) => operation.operation) }]),
  ),
) as unknown as {
  readonly [A in AspectId]: { readonly id: A; readonly options: (typeof aspectOptions)[A]; readonly operations: readonly OperationNameOf<A>[] };
};

/** The short names of an aspect's operations, from the table. */
export type OperationNameOf<A extends AspectId> = Extract<Entry, { readonly aspect: A }>["operation"];

export function isOperationId(value: unknown): value is OperationId {
  return typeof value === "string" && Object.hasOwn(OPERATIONS, value);
}

export function isAspectId(value: unknown): value is AspectId {
  return typeof value === "string" && (ASPECT_IDS as readonly string[]).includes(value);
}

/** The id of the prompt an operation reads. */
export function operationPromptId<I extends OperationId>(id: I): (typeof OPERATIONS)[I]["promptId"] {
  return OPERATIONS[id].promptId;
}

/** The operation `aspect.operation` names, or null when the table has none. */
export function operationIdOf(aspect: string, operation: string): OperationId | null {
  const id = `${aspect}.${operation}`;
  return isOperationId(id) ? id : null;
}

/** The ids of an aspect's operations. */
export function operationsOfAspect(aspect: AspectId): readonly OperationId[] {
  return OPERATION_IDS.filter((id) => OPERATIONS[id].aspect === aspect);
}

/** The id of every prompt the configuration may replace. */
export const OPERATION_PROMPT_IDS = Object.freeze([...new Set(ENTRIES.map((operation) => operation.promptId))]) as readonly OperationPromptId[];
export type OperationPromptId = Entry["promptId"];

/** The option values of an operation as its schema reads them (every field optional). */
export type OperationOptions<I extends OperationId> = z.infer<(typeof OPERATIONS)[I]["optionsSchema"]>;
