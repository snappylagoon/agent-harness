/**
 * Bedrock describes a model it is asked for, from its id: nothing lists them, and nothing needs to.
 *
 * A Bedrock model id names its family (`global.anthropic.claude-sonnet-5-5`, `amazon.titan-embed-text-v2:0`), and what a
 * family can do is known: for Claude, from its generation (`claudeProfile`: how it thinks, whether it takes sampling
 * settings), and for the embedding models, from the table below. So `bedrock-eu:<any id of a known family>` resolves
 * with no `AiProviderModel` written by hand. An id of a family not known here is `null`, which stays `unknown_model`
 * until someone passes its `AiProviderModel`: describing is reading the id, never guessing, and it makes no call.
 *
 * The figures are a floor, so a described model is never told it may send more than it can: Claude's 200 000 tokens of
 * context (some take more) and 32 000 of output (some take more), and a default of 8 192 output tokens per call. A
 * model that takes more is passed as an `AiProviderModel` with its real figures. Nova is not described yet: its limits
 * are not verified.
 */

import { AiFileMedium } from "../../Media";
import { AiOutputModality, multimodalInEmbeddingOut, multimodalInTextOut, produces, reasoningFromEfforts, textInEmbeddingOut } from "../../models/Capabilities";
import type { AiModelCapabilities } from "../../models/Capabilities";
import { AiProviderModelSchema, modelSettingsOf } from "../../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../../models/Catalogue";
import { ClaudeGeneration, bareModelId, claudeProfile } from "./Claude";
import type { ClaudeProfile } from "./Claude";

/** A floor: some Claude models take 1M. */
export const CLAUDE_CONTEXT_TOKENS = 200_000;
// TODO(#1460): declare the output ceiling per generation. 32768 is what the platform asks for; Opus 4 actually caps at
// 32000 on Bedrock, so a 32768 call to it is rejected by Bedrock rather than refused here. The others take more.
export const CLAUDE_OUTPUT_TOKENS = 32_768;
/** What a call asks for unless told otherwise. */
export const DEFAULT_OUTPUT_TOKENS = 8_192;
/** Inputs per call the client sends to Titan; the binding sends them one by one (the family takes a single input). */
export const EMBED_BATCH = 64;
/** Inputs per call Cohere takes (verified: 96 work, 97 is refused). */
export const COHERE_BATCH = 96;
export const CLAUDE_MODALITIES: readonly AiFileMedium[] = [AiFileMedium.Image, AiFileMedium.File];

/**
 * The embedding models verified in eu-west-1, as a lab publishes them, by id without a region prefix. The figures are the
 * measured ones of docs/specs/reports/LIVE_BEDROCK_CHECK.md, not the cards': a card may say more than the service does.
 */
export const EMBEDDINGS: Readonly<Record<string, AiModelCapabilities>> = {
  // 8,192 tokens, and a second, independent limit of 50,000 characters per text.
  "amazon.titan-embed-text-v2:0": textInEmbeddingOut({
    inputTokens: 8192,
    dimensions: [256, 512, 1024],
    normalize: true,
    inputsPerCall: EMBED_BATCH,
    limits: { text: { maxChars: 50_000 } },
  }),
  // Text or one image per call; no normalize switch, no purpose. The card says 128 tokens of text, but the service cuts
  // silently at about 100 (usage is capped at 100 and two texts equal in their first 90 words embed identically), so the
  // empirical value is declared: a chunk never relies on what is cut.
  "amazon.titan-embed-image-v1": multimodalInEmbeddingOut({
    modalities: [AiFileMedium.Image],
    inputTokens: 100,
    dimensions: [256, 384, 1024],
    inputsPerCall: EMBED_BATCH,
  }),
  // 512 tokens and 2,048 characters per text (a longer one is refused as 'Invalid parameter combination'), 96 per call.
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
  // Cohere v4 takes images on the wire too, but this binding sends texts only (`cohereBody` has `texts`), so only text is
  // declared: a capability claimed here would be accepted by the gate and then not sent.
  "cohere.embed-v4:0": textInEmbeddingOut({
    inputTokens: 128_000,
    dimensions: [256, 512, 1024, 1536],
    purposes: true,
    inputsPerCall: COHERE_BATCH,
  }),
};

/**
 * Explicit prompt caching on Claude, as AWS documents it (the table "Supported models, Regions, and explicit caching
 * limits", https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html, read 2026-12-07): every model listed
 * takes up to 4 cache checkpoints per request in `system`, `messages` and `tools`, and both the 5-minute and the 1-hour
 * lifetime. What differs is the least prefix, in tokens, before a checkpoint (summed over tools, system and messages).
 * A model the table does not list (Sonnet 4.5, Opus 4.1 ...) is absent here: its limits are unknown, and nothing is built
 * on an unknown. The lookback is about 20 content blocks before a checkpoint, so a prefix longer than that wants a
 * checkpoint inside it.
 */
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

/** The documented minimum cacheable prefix of a Claude model, or `undefined` when the table does not list it. */
export function claudeCacheMinTokens(profile: ClaudeProfile): number | undefined {
  return CLAUDE_CACHE_MIN_TOKENS[`${profile.family}-${profile.version[0]}.${profile.version[1]}`];
}

function claude(modelId: string): AiModelCapabilities | null {
  const profile = claudeProfile(modelId);
  if (profile === null || profile.generation === ClaudeGeneration.Retired) {
    // Not Claude, or a generation Bedrock rejects every call to.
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
    // Every Claude described here (3.7 on) takes them; without, a run is never cached.
    cachePoints: true,
    cacheMinTokens,
    cachePointsMax: documented ? CLAUDE_CACHE_POINTS_MAX : undefined,
    cacheTtl1h: documented ? true : undefined,
    cachePrefixPointsDefault: documented ? true : undefined,
  });
}

/** The model as Bedrock serves it, from its id, or `null` for a family not described here. */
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
