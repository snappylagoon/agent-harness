
import { AiFileMedium } from "../../Media";
import { AiOutputModality, multimodalInEmbeddingOut, multimodalInTextOut, produces, reasoningFromEfforts, textInEmbeddingOut } from "../../models/Capabilities";
import type { AiModelCapabilities } from "../../models/Capabilities";
import { AiProviderModelSchema, modelSettingsOf } from "../../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../../models/Catalogue";
import { ClaudeGeneration, bareModelId, claudeProfile } from "./Claude";
import type { ClaudeProfile } from "./Claude";

export const CLAUDE_CONTEXT_TOKENS = 200_000;
export const CLAUDE_OUTPUT_TOKENS = 32_768;
export const DEFAULT_OUTPUT_TOKENS = 8_192;
export const EMBED_BATCH = 64;
export const COHERE_BATCH = 96;
export const CLAUDE_MODALITIES: readonly AiFileMedium[] = [AiFileMedium.Image, AiFileMedium.File];

export const EMBEDDINGS: Readonly<Record<string, AiModelCapabilities>> = {
  "amazon.titan-embed-text-v2:0": textInEmbeddingOut({
    inputTokens: 8192,
    dimensions: [256, 512, 1024],
    normalize: true,
    inputsPerCall: EMBED_BATCH,
    limits: { text: { maxChars: 50_000 } },
  }),
  "amazon.titan-embed-image-v1": multimodalInEmbeddingOut({
    modalities: [AiFileMedium.Image],
    inputTokens: 100,
    dimensions: [256, 384, 1024],
    inputsPerCall: EMBED_BATCH,
  }),
  "cohere.embed-multilingual-v3": textInEmbeddingOut({
    inputTokens: 512,
    dimensions: [1024],
    purposes: true,
    inputsPerCall: COHERE_BATCH,
    limits: { text: { maxChars: 2048 } },
  }),
  "cohere.embed-english-v3": textInEmbeddingOut({
    inputTokens: 512,
    dimensions: [1024],
    purposes: true,
    inputsPerCall: COHERE_BATCH,
    limits: { text: { maxChars: 2048 } },
  }),
  "cohere.embed-v4:0": textInEmbeddingOut({
    inputTokens: 128_000,
    dimensions: [256, 512, 1024, 1536],
    purposes: true,
    inputsPerCall: COHERE_BATCH,
  }),
};

const CLAUDE_CACHE_POINTS_MAX = 4;
const CLAUDE_CACHE_MIN_TOKENS: Readonly<Record<string, number>> = {
  "opus-4.5": 4096,
  "opus-4.6": 4096,
  "opus-4.7": 4096,
  "opus-4.8": 1024,
  "opus-5.0": 512,
  "opus-5.5": 512,
  "sonnet-4.6": 1024,
  "sonnet-5.0": 1024,
  "sonnet-5.5": 512,
  "haiku-4.5": 4096,
  "haiku-5.5": 512,
  "fable-5.0": 512,
  "fable-5.1": 512,
  "fable-5.2": 512,
};

export function claudeCacheMinTokens(profile: ClaudeProfile): number | undefined {
  return CLAUDE_CACHE_MIN_TOKENS[`${profile.family}-${profile.version[0]}.${profile.version[1]}`];
}

function claude(modelId: string): AiModelCapabilities | null {
  const profile = claudeProfile(modelId);
  if (profile === null || profile.generation === ClaudeGeneration.Retired) {
    return null;
  }
  const cacheMinTokens = claudeCacheMinTokens(profile);
  const documented = cacheMinTokens !== undefined;
  return multimodalInTextOut({
    modalities: CLAUDE_MODALITIES,
    contextTokens: CLAUDE_CONTEXT_TOKENS,
    outputTokens: CLAUDE_OUTPUT_TOKENS,
    reasoning: reasoningFromEfforts(profile.reasoningEfforts, profile.reasoningBudget),
    sampling: profile.sampling,
    cachePoints: true,
    cacheMinTokens,
    cachePointsMax: documented ? CLAUDE_CACHE_POINTS_MAX : undefined,
    cacheTtl1h: documented ? true : undefined,
    cachePrefixPointsDefault: documented ? true : undefined,
  });
}

export function describeModel(provider: AiProvider, modelId: string): AiProviderModel | null {
  const capabilities = claude(modelId) ?? EMBEDDINGS[bareModelId(modelId)] ?? null;
  if (capabilities === null) {
    return null;
  }
  const chat = produces(capabilities, AiOutputModality.Text);
  const defaults = chat ? { maxOutputTokens: DEFAULT_OUTPUT_TOKENS } : {};
  return AiProviderModelSchema.parse({
    providerId: provider.id,
    id: modelId,
    settings: modelSettingsOf(capabilities, { defaults }),
  });
}
