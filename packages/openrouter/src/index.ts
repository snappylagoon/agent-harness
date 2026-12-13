// The OpenRouter wire shapes as Zod schemas and TypeScript types, generated from the vendored spec
// (packages/openrouter/spec). Browser-safe: the only runtime import is zod.
//
// Types: request types use z.input (a field with a default is optional for the caller), response
// types use z.infer (z.output: the parsed value, defaults applied).
import * as z from "zod";

import {
  zChatRequest,
  zChatResult,
  zCreateEmbeddingsBody,
  zCreateEmbeddingsResponse,
  zCreateRerankBody,
  zCreateRerankResponse,
  zDecisionsRequest,
  zDecisionsResponse,
  zBadRequestResponse,
  zExtractionsRequest,
  zExtractionsResponse,
  zGenerationContentResponse,
  zGenerationResponse,
  zListEndpointsResponse2,
  zListModelsUserResponse,
  zMessagesRequest,
  zMessagesResult,
  zGetModelsResponse,
  zOpenResponsesResult,
  zResponsesRequest,
  zImageGenerationRequest,
  zImageGenerationResponse,
  zImageStreamingResponse,
  zImageGenerationJobResponse,
  zImageModelsListResponse,
  zVideoGenerationRequest,
  zVideoGenerationResponse,
  zVideoModelsListResponse,
  zSpeechRequest,
  zSpeechModelsListResponse,
  zSttRequest,
  zSttResponse,
  zTranscriptionModelsListResponse,
} from "./generated/zod.gen.ts";

export * from "./generated/zod.gen.ts";
export { schemaExportNames } from "./generated/names.gen.ts";
export * from "./Streams.ts";
import { zTranscriptionForm } from "./TranscriptionForm.ts";

// One schema pair under both names: the Systemone endpoint and /api/alpha/decisions share a shape.
export const zDecisionsResult = zDecisionsResponse;
export const zSystemoneRequest = zDecisionsRequest;
export const zSystemoneResult = zDecisionsResponse;
export const zExtractionsResult = zExtractionsResponse;
export const zResponsesResult = zOpenResponsesResult;
export const zEmbeddingsRequest = zCreateEmbeddingsBody;
export const zEmbeddingsResult = zCreateEmbeddingsResponse;
export const zRerankRequest = zCreateRerankBody;
export const zRerankResult = zCreateRerankResponse;
export const zModelsList = zGetModelsResponse;
export const zModelEndpoints = zListEndpointsResponse2;
export const zUserModels = zListModelsUserResponse;
export const zGeneration = zGenerationResponse;
export const zGenerationContent = zGenerationContentResponse;
/** The error body (the same shape under 17 names in the spec). */
export const zApiError = zBadRequestResponse;

// Request types: z.input.
export type ChatRequest = z.input<typeof zChatRequest>;
export type MessagesRequest = z.input<typeof zMessagesRequest>;
export type ResponsesRequest = z.input<typeof zResponsesRequest>;
export type EmbeddingsRequest = z.input<typeof zEmbeddingsRequest>;
export type RerankRequest = z.input<typeof zRerankRequest>;
export type DecisionsRequest = z.input<typeof zDecisionsRequest>;
export type SystemoneRequest = DecisionsRequest;
export type ExtractionsRequest = z.input<typeof zExtractionsRequest>;

// Response types: z.infer.
export type ChatResult = z.infer<typeof zChatResult>;
export type MessagesResult = z.infer<typeof zMessagesResult>;
export type ResponsesResult = z.infer<typeof zOpenResponsesResult>;
export type EmbeddingsResult = z.infer<typeof zEmbeddingsResult>;
export type RerankResult = z.infer<typeof zRerankResult>;
export type DecisionsResult = z.infer<typeof zDecisionsResponse>;
export type SystemoneResult = DecisionsResult;
export type ExtractionsResult = z.infer<typeof zExtractionsResponse>;
export type ModelsList = z.infer<typeof zModelsList>;
export type ModelEndpoints = z.infer<typeof zModelEndpoints>;
export type UserModels = z.infer<typeof zUserModels>;
export type Generation = z.infer<typeof zGeneration>;
export type GenerationContent = z.infer<typeof zGenerationContent>;
export type ApiError = z.infer<typeof zApiError>;

// The image, video, speech and transcription kinds (spec names; the generator folds `STT` to `Stt`).
export * from "./TranscriptionForm.ts";
export const zSTTRequest = zSttRequest;
export const zSTTResponse = zSttResponse;
export type ImageGenerationRequest = z.input<typeof zImageGenerationRequest>;
export type ImageGenerationResponse = z.infer<typeof zImageGenerationResponse>;
export type ImageStreamingResponse = z.infer<typeof zImageStreamingResponse>;
export type ImageGenerationJobResponse = z.infer<typeof zImageGenerationJobResponse>;
export type ImageModelsListResponse = z.infer<typeof zImageModelsListResponse>;
export type VideoGenerationRequest = z.input<typeof zVideoGenerationRequest>;
export type VideoGenerationResponse = z.infer<typeof zVideoGenerationResponse>;
export type VideoModelsListResponse = z.infer<typeof zVideoModelsListResponse>;
export type SpeechRequest = z.input<typeof zSpeechRequest>;
export type SpeechModelsListResponse = z.infer<typeof zSpeechModelsListResponse>;
export type STTRequest = z.input<typeof zSttRequest>;
export type STTResponse = z.infer<typeof zSttResponse>;
export type TranscriptionModelsListResponse = z.infer<typeof zTranscriptionModelsListResponse>;
export type TranscriptionForm = z.input<typeof zTranscriptionForm>;
