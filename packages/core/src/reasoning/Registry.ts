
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
  plainAdapter("fake", { replay: ReasoningReplay.Own }),
  plainAdapter("stress", { replay: ReasoningReplay.Own }),
  plainAdapter("ollama", { replay: ReasoningReplay.Own }),
];

const UNKNOWN = plainAdapter("unknown");

export type AdapterKey = {
  readonly dialect?: unknown;
  readonly labModelId?: string | undefined;
  readonly modelId: string;
  readonly protocol?: string | undefined;
};

export function adapterFor(key: AdapterKey): AiReasoningAdapter {
  if (key.protocol === OpenAiFlavour.OpenAi && key.dialect === OpenAiDialect.DeepSeek) return DEEPSEEK_DIRECT;
  if (key.protocol === OpenAiFlavour.OpenRouter && key.labModelId?.startsWith("openai/")) return plainAdapter("openai", { replay: ReasoningReplay.Own });
  const lab = key.labModelId?.split("/", 1)[0];
  const byLab = lab === undefined ? undefined : ADAPTERS.find((adapter) => adapter.family === lab);
  return (
    byLab ??
    ADAPTERS.find((adapter) => adapter.matchesModelId?.(key.modelId)) ??
    ADAPTERS.find((adapter) => adapter.family === bareModelId(key.modelId).split(".", 1)[0]) ??
    ADAPTERS.find((adapter) => adapter.family === key.protocol) ??
    UNKNOWN
  );
}
