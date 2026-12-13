/**
 * The reasoning adapters, one line each. Adding a family is an adapter file here, a line below, and a card in
 * `config/model_labs.yaml` whose `reasoning` facts say which efforts it takes.
 *
 * Lookup goes by what the catalogue says (the offering's lab, from its card), then by the wire model id for a binding
 * that has nothing else, then by protocol; a model nobody claims gets the plain adapter, which drops every replayed
 * reasoning block and refuses an effort.
 */

import { bareModelId } from "../bindings/bedrock/Claude";
import { ReasoningReplay } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";
import { anthropicAdapter } from "./Anthropic";
import { flatEffortAdapter } from "./FlatEffort";
import { plainAdapter } from "./Plain";
import { OpenAiDialect, OpenAiFlavour } from "../converters/openai/OpenAiWire";

const DEEPSEEK_DIRECT = plainAdapter("deepseek", { replay: ReasoningReplay.Own });

export const ADAPTERS: readonly AiReasoningAdapter[] = [
  anthropicAdapter,
  plainAdapter("xai"),
  flatEffortAdapter("zai"),
  flatEffortAdapter("moonshotai"),
  plainAdapter("deepseek"),
  plainAdapter("qwen"),
  // The scripted test double: it keeps what it is sent, so a test can read it.
  plainAdapter("fake", { replay: ReasoningReplay.Own }),
  // A local model's thinking is a plain string, replayed as it was written.
  plainAdapter("ollama", { replay: ReasoningReplay.Own }),
];

const UNKNOWN = plainAdapter("unknown");

/** What names a model to the registry: its card's lab, its wire id, and the protocol that serves it. */
export type AdapterKey = {
  readonly dialect?: unknown;
  readonly labModelId?: string | undefined;
  readonly modelId: string;
  readonly protocol?: string | undefined;
};

export function adapterFor(key: AdapterKey): AiReasoningAdapter {
  if (key.protocol === OpenAiFlavour.OpenAi && key.dialect === OpenAiDialect.DeepSeek) return DEEPSEEK_DIRECT;
  // OpenRouter carries structured reasoning details across tool continuations, including encrypted OpenAI blocks.
  if (key.protocol === OpenAiFlavour.OpenRouter && key.labModelId?.startsWith("openai/")) return plainAdapter("openai", { replay: ReasoningReplay.Own });
  const lab = key.labModelId?.split("/", 1)[0];
  const byLab = lab === undefined ? undefined : ADAPTERS.find((adapter) => adapter.family === lab);
  return (
    byLab ??
    ADAPTERS.find((adapter) => adapter.matchesModelId?.(key.modelId)) ??
    // A Bedrock id is `<region.>?<vendor>.<model>`, and the vendor is the lab (`global.<vendor>.<model>`).
    ADAPTERS.find((adapter) => adapter.family === bareModelId(key.modelId).split(".", 1)[0]) ??
    ADAPTERS.find((adapter) => adapter.family === key.protocol) ??
    UNKNOWN
  );
}
