import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { ChatRoute } from "@agent-harness/core/Execution";
import { OpenAiBinding } from "@agent-harness/core/bindings/openai/Binding";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { TranscribeRequest, TranscribeUpload } from "@agent-harness/core/MediaKinds";

import { mediaFetch, mediaFixture } from "./MediaSupport";
import type { MediaAnswer } from "./MediaSupport";
import { providerOf, routeOf } from "./Support";

const BASE = "https://api.openai.com/v1";
const route = routeOf(providerOf(ConverterProtocol.OpenAi), "m");
const strict: ChatRoute = { ...route, requireParameters: true };

function binding(...script: MediaAnswer[]) {
  const fake = mediaFetch(...script);
  return { fake, openai: new OpenAiBinding({ baseUrl: BASE, apiKey: "k", fetch: fake.fetch, attempts: 1, clock: new ManualClock() }) };
}

function ok<T>(value: T): Exclude<T, { readonly message: string; readonly kind: unknown }> {
  if (isAiCallError(value)) {
    throw new Error(value.message);
  }
  return value as never;
}

const speech = { model: "tts-1", input: "hi", voice: "alloy", response_format: "wav" as const, speed: 1.5, instructions: "calm" };
const extras = { session_id: "s", user: "u", provider: { only: ["x"] } };
const sttJson = {
  model: "whisper-1",
  input_audio: { data: "AAEC", format: "wav" },
  language: "en",
  temperature: 0.2,
  timestamp_granularities: ["word" as const],
  response_format: "verbose_json" as const,
};

describe("OpenAI speech", () => {
  test("posts only the fields OpenAI defines and reads the audio", async () => {
    const { fake, openai } = binding({ bytes: new Uint8Array([5, 6]), contentType: "audio/wav" });
    const audio = ok(await openai.speech({ ...speech, ...extras }, route));
    expect([fake.sent[0]?.url, fake.sent[0]?.headers["authorization"], [...audio.bytes], audio.contentType]).toEqual([`${BASE}/audio/speech`, "Bearer k", [5, 6], "audio/wav"]);
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual(speech);
  });

  test("a field OpenAI does not define is refused when the route requires every parameter", async () => {
    const { fake, openai } = binding({ bytes: new Uint8Array([1]) });
    const refused = await openai.speech({ ...speech, session_id: "s" }, strict);
    expect(isAiCallError(refused) && [refused.code, refused.message.startsWith("session_id")]).toEqual([AiErrorCode.UnsupportedSetting, true]);
    expect(fake.sent).toHaveLength(0);
  });

  test("a missing voice is refused before any request", async () => {
    const { fake, openai } = binding();
    const { voice: _voice, ...noVoice } = speech;
    const refused = await openai.speech(noVoice, route);
    expect(isAiCallError(refused) && refused.message.startsWith("voice")).toBe(true);
    expect(fake.sent).toHaveLength(0);
  });
});

describe("OpenAI transcription", () => {
  test("a JSON request becomes a multipart form with the file and the fields OpenAI defines", async () => {
    const { fake, openai } = binding({ json: await mediaFixture("stt-openai-response") });
    const answer = ok(await openai.transcribe({ ...sttJson, ...extras }, route));
    const form = fake.sent[0]?.form;
    expect([fake.sent[0]?.url, fake.sent[0]?.headers["content-type"]]).toEqual([`${BASE}/audio/transcriptions`, undefined]);
    expect([form?.get("model"), form?.get("language"), form?.get("temperature"), form?.get("response_format"), form?.getAll("timestamp_granularities[]")]).toEqual(["whisper-1", "en", "0.2", "verbose_json", ["word"]]);
    expect([form?.has("session_id"), form?.has("user"), form?.has("provider"), (form?.get("file") as File).name]).toEqual([false, false, false, "audio.wav"]);
    expect(answer).toMatchObject({ text: "hello world", usage: { input_tokens: 14 } });
  });

  test("an uploaded file is forwarded as is, and an answer in the OpenRouter shape is kept whole", async () => {
    const upload: TranscribeUpload = { kind: "multipart", model: "whisper-1", file: { bytes: new Uint8Array([1]), contentType: "audio/mpeg", filename: "a.mp3" }, fields: { model: "whisper-1", prompt: "names" } };
    const { fake, openai } = binding({ json: await mediaFixture("stt-response") });
    expect(ok(await openai.transcribe(upload, route))).toMatchObject({ text: "hello world", duration: 1.5 });
    expect([fake.sent[0]?.form?.get("prompt"), (fake.sent[0]?.form?.get("file") as File).name]).toEqual(["names", "a.mp3"]);
  });

  test("what cannot be mapped is a request error", async () => {
    const wav = { bytes: new Uint8Array(), contentType: "audio/wav", filename: "a.wav" };
    const table: [string, TranscribeRequest, ChatRoute][] = [
      ["a url input", { model: "m", input_audio: { url: "https://example.test/a.wav" } }, route],
      ["a field OpenAI lacks under require_parameters", { ...sttJson, diarize: true }, strict],
      ["a format it does not serve", { kind: "multipart", model: "m", file: wav, fields: { response_format: "srt" } }, route],
    ];
    for (const [name, request, chatRoute] of table) {
      const { fake, openai } = binding();
      const result = await openai.transcribe(request, chatRoute);
      expect([name, isAiCallError(result) && result.code, fake.sent.length]).toEqual([name, AiErrorCode.UnsupportedSetting, 0]);
    }
  });

  test("an answer without text is malformed, and a failure maps its status", async () => {
    const malformed = await binding({ json: { nothing: true } }).openai.transcribe(sttJson, route);
    expect(isAiCallError(malformed) && malformed.code).toBe(AiErrorCode.MalformedResponse);
    const limited = await binding({ status: 429, json: { error: { message: "slow down" } } }).openai.transcribe(sttJson, route);
    expect(isAiCallError(limited) && [limited.status, limited.retryable]).toEqual([429, true]);
  });
});
