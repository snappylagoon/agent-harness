import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import type { AspectId } from "@agent-harness/core/operations/Names";

const { Chat, Decision, Embedding } = ENDPOINT_KINDS;

/** Bedrock model addresses the golden tests use (a `bedrock-eu` provider: the AWS credential chain). */
export const BEDROCK_MODELS = {
  /** The decision model of the chains (catalogue key `haiku55`). */
  Haiku55: "bedrock-eu:eu.anthropic.claude-haiku-5-5",
  /** The chat model of the plain bedrock tests. */
  Haiku45: "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0",
  /** The embedder. */
  TitanV2: "bedrock-eu:amazon.titan-embed-text-v2:0",
} as const;

export type AspectSettings = Readonly<Record<string, unknown>>;
export type OperationsSettings = Partial<Record<AspectId, AspectSettings>>;

/** A small threshold so summarising happens in a short test. */
export const SMALL_SUMMARIZE_OVER_TOKENS = 2_000;

const ALL_ASPECTS: readonly AspectId[] = ["title", "memory", "decisions", "permission", "summaries", "catalogue"];

const decisionChain = (): readonly Record<string, unknown>[] => [{ endpoint: Decision, model: BEDROCK_MODELS.Haiku55 }, { endpoint: Chat }];

/** Each aspect switched on, as in plan section 2 G01 scene 1. */
export const aspect: Record<AspectId, () => AspectSettings> = {
  title: () => ({ enabled: true }),
  memory: () => ({
    enabled: true,
    // recall reads the facts of other sessions only with `sources: tenant` (the default is the session's own)
    operations: { recall: { options: { sources: "tenant" }, executors: [{ endpoint: Embedding, model: BEDROCK_MODELS.TitanV2 }, { endpoint: Chat }] } },
  }),
  decisions: () => ({ enabled: true, executors: decisionChain() }),
  permission: () => ({ enabled: true, executors: decisionChain() }),
  summaries: () => ({ enabled: true, options: { summarize_over_tokens: SMALL_SUMMARIZE_OVER_TOKENS } }),
  catalogue: () => ({ enabled: true, executors: decisionChain() }),
};

/** The `operations` object of a session type with the named aspects on (all six when none are named). */
export function operationsSettings(aspects: readonly AspectId[] = ALL_ASPECTS): OperationsSettings {
  return Object.fromEntries(aspects.map((id) => [id, aspect[id]()]));
}
