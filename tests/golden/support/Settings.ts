import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import type { AspectId } from "@agent-harness/core/operations/Names";

const { Chat, Decision, Embedding } = ENDPOINT_KINDS;

export const BEDROCK_MODELS = {
  Haiku55: "bedrock-eu:eu.anthropic.claude-haiku-5-5",
  Haiku45: "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0",
  TitanV2: "bedrock-eu:amazon.titan-embed-text-v2:0",
} as const;

export type AspectSettings = Readonly<Record<string, unknown>>;
export type OperationsSettings = Partial<Record<AspectId, AspectSettings>>;

export const SMALL_SUMMARIZE_OVER_TOKENS = 2_000;

const ALL_ASPECTS: readonly AspectId[] = ["title", "memory", "decisions", "permission", "summaries", "compaction", "catalogue"];

const decisionChain = (): readonly Record<string, unknown>[] => [{ endpoint: Decision, model: BEDROCK_MODELS.Haiku55 }, { endpoint: Chat }];

export const aspect: Record<AspectId, () => AspectSettings> = {
  title: () => ({ enabled: true }),
  memory: () => ({
    enabled: true,
    operations: { recall: { options: { sources: "tenant" }, executors: [{ endpoint: Embedding, model: BEDROCK_MODELS.TitanV2 }, { endpoint: Chat }] } },
  }),
  decisions: () => ({ enabled: true, executors: decisionChain() }),
  permission: () => ({ enabled: true, executors: decisionChain() }),
  summaries: () => ({ enabled: true }),
  compaction: () => ({ options: { summarize_over_tokens: SMALL_SUMMARIZE_OVER_TOKENS } }),
  catalogue: () => ({ enabled: true, executors: decisionChain() }),
};

export function operationsSettings(aspects: readonly AspectId[] = ALL_ASPECTS): OperationsSettings {
  return Object.fromEntries(aspects.map((id) => [id, aspect[id]()]));
}
