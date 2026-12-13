import { describe, expect, test } from "bun:test";

import { generated } from "./Support";

// The image, video, speech and transcription schemas: one minimal valid value and one invalid value each.

const job = { id: "gen-1", polling_url: "https://example.test/jobs/gen-1", status: "pending" };

const requests: [name: string, valid: unknown, invalid: unknown][] = [
  ["zImageGenerationRequest", { model: "m", prompt: "a panda" }, { prompt: "no model" }],
  ["zVideoGenerationRequest", { model: "m", prompt: "a sunset" }, { prompt: "no model" }],
  ["zSpeechRequest", { model: "m", input: "Hello" }, { model: "m" }],
  ["zSttRequest", { model: "m", input_audio: { data: "AAAA", format: "wav" } }, { input_audio: { data: "AAAA", format: "wav" } }],
  ["zTranscriptionForm", { model: "m", file: new Blob(["x"]), "timestamp_granularities[]": ["word"] }, { file: new Blob(["x"]) }],
];

const responses: [name: string, valid: unknown, invalid: unknown][] = [
  ["zImageGenerationResponse", { created: 1, data: [{ url: "https://example.test/a.png" }] }, { created: 1 }],
  ["zImageGenerationJobResponse", job, { id: "gen-1" }],
  ["zVideoGenerationResponse", job, { id: "gen-1" }],
  ["zImageModelsListResponse", { data: [] }, {}],
  ["zVideoModelsListResponse", { data: [] }, {}],
  ["zSpeechModelsListResponse", { data: [] }, {}],
  ["zTranscriptionModelsListResponse", { data: [] }, {}],
  ["zSttResponse", { text: "hello" }, { segments: [] }],
];

describe("the media kinds' generated schemas", () => {
  test.each([...requests, ...responses])("%s parses a minimal value and rejects an invalid one", (name, valid, invalid) => {
    expect(generated[name].safeParse(valid).success).toBe(true);
    expect(generated[name].safeParse(invalid).success).toBe(false);
  });

  test.each([["zSTTRequest", "zSttRequest"], ["zSTTResponse", "zSttResponse"]])("%s is the generated %s", (alias, name) => {
    expect(generated[alias]).toBe(generated[name]);
  });
});
