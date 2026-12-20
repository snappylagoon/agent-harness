import { kindById } from "@agent-harness/core";
import { AI_PREFIX, HEADER_REQUEST_ID } from "@agent-harness/protocol";


export { HEADER_REQUEST_ID };
export const HEADER_GENERATION_ID = "X-Generation-Id";
export const HEADER_DROPPED_FIELDS = "X-Dropped-Fields";

export const aiPath = (suffix: string): string => `${AI_PREFIX}/${suffix}`;

const suffixOf = (kind: string, index = 0): string => {
  const suffix = kindById(kind)?.paths[index];
  if (suffix === undefined) {
    throw new Error(`the kinds table has no path ${index} for the kind ${kind}`);
  }
  return suffix;
};

export const V1Path = {
  ChatCompletions: aiPath(suffixOf("chat")),
  Responses: aiPath(suffixOf("responses")),
  Messages: aiPath(suffixOf("messages")),
  Embeddings: aiPath(suffixOf("embedding")),
  EmbeddingsModels: aiPath(`${suffixOf("embedding")}/models`),
  Rerank: aiPath(suffixOf("rerank")),
  RerankModels: aiPath(`${suffixOf("rerank")}/models`),
  Decisions: aiPath(suffixOf("decision", 0)),
  Systemone: aiPath(suffixOf("decision", 1)),
  Extractions: aiPath(suffixOf("extraction")),
  Images: aiPath(suffixOf("image", 0)),
  ImagesJobs: aiPath(suffixOf("image", 1)),
  ImagesJob: aiPath(`${suffixOf("image", 1)}/{jobId}`),
  ImagesModels: aiPath(`${suffixOf("image", 0)}/models`),
  Videos: aiPath(suffixOf("video")),
  Video: aiPath(`${suffixOf("video")}/{jobId}`),
  VideoContent: aiPath(`${suffixOf("video")}/{jobId}/content`),
  VideosModels: aiPath(`${suffixOf("video")}/models`),
  Speech: aiPath(suffixOf("speech")),
  SpeechModels: aiPath(`${suffixOf("speech")}/models`),
  Transcriptions: aiPath(suffixOf("transcription")),
  TranscriptionsModels: aiPath(`${suffixOf("transcription")}/models`),
  Models: aiPath("models"),
  ModelEndpoints: aiPath("models/{author}/{slug}/endpoints"),
  Generation: aiPath("generation"),
  GenerationContent: aiPath("generation/content"),
  Capabilities: aiPath("capabilities"),
} as const;

export const V1RouteId = {
  Chat: "chat",
  Responses: "responses",
  Messages: "messages",
  Embeddings: "embeddings",
  EmbeddingsModels: "embeddings_models",
  Rerank: "rerank",
  RerankModels: "rerank_models",
  Systemone: "systemone",
  Decisions: "decisions",
  Extractions: "extractions",
  Images: "images",
  ImagesJobs: "images_jobs",
  ImagesJob: "images_job",
  ImagesModels: "images_models",
  Videos: "videos",
  Video: "video",
  VideoContent: "video_content",
  VideosModels: "videos_models",
  Speech: "speech",
  SpeechModels: "speech_models",
  Transcriptions: "transcriptions",
  TranscriptionsModels: "transcriptions_models",
  Models: "models",
  ModelEndpoints: "model_endpoints",
  Generation: "generation",
  GenerationContent: "generation_content",
  Capabilities: "capabilities",
} as const;
export type V1RouteId = (typeof V1RouteId)[keyof typeof V1RouteId];

export const SSE_CONTENT_TYPE = "text/event-stream";
