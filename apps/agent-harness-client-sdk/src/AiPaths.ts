// The path suffixes (under AI_PREFIX) of the model API kinds, for the browser-safe SDK that cannot import the core package. The kinds table
// in `packages/core/src/ai/Kinds.ts` is the source of truth: tests/client-sdk/Ai.test.ts keeps this module equal to it.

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

/** The list of models of a kind: `<kind path>/models`. */
export const modelsPath = (kindPath: string): string => `${kindPath}/models`;
