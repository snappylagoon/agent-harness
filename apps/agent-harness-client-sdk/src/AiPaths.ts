
export const AI_PATH = {
  chat: "chat/completions",
  responses: "responses",
  messages: "messages",
  image: "images",
  imageJobs: "images/jobs",
  video: "videos",
  speech: "audio/speech",
  transcription: "audio/transcriptions",
  decision: "decisions",
  systemone: "systemone",
  extraction: "extractions",
  embedding: "embeddings",
  rerank: "rerank",
  models: "models",
  generation: "generation",
  capabilities: "capabilities",
} as const;

export const modelsPath = (kindPath: string): string => `${kindPath}/models`;
