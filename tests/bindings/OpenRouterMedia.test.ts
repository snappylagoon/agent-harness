import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { OpenRouterBinding } from "@agent-harness/core/bindings/openrouter/Binding";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { TranscribeUpload } from "@agent-harness/core/MediaKinds";

import { mediaFetch, mediaFixture } from "./MediaSupport";
import type { MediaAnswer } from "./MediaSupport";
import { providerOf, routeOf } from "./Support";

const BASE = "https://openrouter.ai/api/v1";
const route = routeOf(providerOf(ConverterProtocol.OpenRouter), "m");

function binding(...script: MediaAnswer[]) {
  const fake = mediaFetch(...script);
  return { fake, router: new OpenRouterBinding({ baseUrl: BASE, apiKey: "k", fetch: fake.fetch, attempts: 1, clock: new ManualClock() }) };
}

function ok<T>(value: T): Exclude<T, { readonly message: string; readonly kind: unknown }> {
  if (isAiCallError(value)) {
    throw new Error(value.message);
  }
  return value as never;
}

const imageRequest = { model: "google/imagen", prompt: "a cat" };
const videoRequest = { model: "google/veo", prompt: "a dog" };
const speechRequest = { model: "openai/tts", input: "hi", voice: "alloy", response_format: "mp3" as const };
const sttRequest = { model: "openai/whisper", input_audio: { data: "AAEC", format: "wav" } };

type Call = (router: OpenRouterBinding) => Promise<unknown>;

describe("OpenRouter media: request and answer", () => {
  test("each JSON call posts to its path with the bearer key and the body as given", async () => {
    const table: [string, string, unknown, unknown, Call][] = [
      ["image", `${BASE}/images`, imageRequest, await mediaFixture("image-response"), (r) => r.image(imageRequest, route)],
      ["imageJobCreate", `${BASE}/images/jobs`, imageRequest, await mediaFixture("image-job-pending"), (r) => r.imageJobCreate(imageRequest, route)],
      ["videoCreate", `${BASE}/videos`, videoRequest, await mediaFixture("video-job-pending"), (r) => r.videoCreate(videoRequest, route)],
      ["transcribe", `${BASE}/audio/transcriptions`, sttRequest, await mediaFixture("stt-response"), (r) => r.transcribe(sttRequest, route)],
    ];
    for (const [name, url, body, json, call] of table) {
      const { fake, router } = binding({ json });
      expect([name, ok(await call(router))]).toEqual([name, json]);
      expect([name, fake.sent[0]?.method, fake.sent[0]?.url, fake.sent[0]?.headers["authorization"], fake.sent[0]?.headers["content-type"]]).toEqual([name, "POST", url, "Bearer k", "application/json"]);
      expect([name, JSON.parse(fake.sent[0]?.body ?? "")]).toEqual([name, body]);
    }
  });

  test("speech answers the bytes with the content type of the provider", async () => {
    const { fake, router } = binding({ bytes: new Uint8Array([1, 2, 3]), contentType: "audio/mpeg" });
    const audio = ok(await router.speech(speechRequest, route));
    expect([fake.sent[0]?.url, [...audio.bytes], audio.contentType]).toEqual([`${BASE}/audio/speech`, [1, 2, 3], "audio/mpeg"]);
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual(speechRequest);
  });

  test("an uploaded file goes as a multipart form without a content-type header", async () => {
    const upload: TranscribeUpload = {
      kind: "multipart",
      model: "openai/whisper",
      provider: { only: ["openai"] },
      file: { bytes: new Uint8Array([9, 8]), contentType: "audio/wav", filename: "a.wav" },
      fields: { model: "openai/whisper", language: "en" },
    };
    const { fake, router } = binding({ json: await mediaFixture("stt-response") });
    expect(ok(await router.transcribe(upload, route)).text).toBe("hello world");
    const form = fake.sent[0]?.form;
    expect(fake.sent[0]?.headers["content-type"]).toBeUndefined();
    expect([form?.get("model"), form?.get("language"), form?.get("provider")]).toEqual(["openai/whisper", "en", JSON.stringify({ only: ["openai"] })]);
    const file = form?.get("file") as File;
    expect([file.name, [...new Uint8Array(await file.arrayBuffer())]]).toEqual(["a.wav", [9, 8]]);
  });
});

describe("OpenRouter media: jobs", () => {
  test("an image job is created, polled while pending, then completed", async () => {
    const { fake, router } = binding(
      { json: await mediaFixture("image-job-pending") },
      { json: await mediaFixture("image-job-pending") },
      { json: await mediaFixture("image-job-completed") },
    );
    const created = ok(await router.imageJobCreate(imageRequest, route));
    const pending = ok(await router.imageJobGet(created.id, route));
    const done = ok(await router.imageJobGet(created.id, route));
    expect([created.status, pending.status, done.status, done.urls]).toEqual(["pending", "pending", "completed", ["https://example.test/i.png"]]);
    expect(fake.sent.slice(1).map((sent) => [sent.method, sent.url])).toEqual([
      ["GET", `${BASE}/images/jobs/job-img-1`],
      ["GET", `${BASE}/images/jobs/job-img-1`],
    ]);
  });

  test("a video job is polled and its content read, with the id percent-encoded", async () => {
    const { fake, router } = binding({ json: await mediaFixture("video-job-completed") }, { bytes: new Uint8Array([0, 0, 0, 24]), contentType: "video/mp4" });
    const job = ok(await router.videoGet("job vid/1", route));
    const file = ok(await router.videoContent("job vid/1", route));
    expect([job.status, file.contentType, [...file.bytes]]).toEqual(["completed", "video/mp4", [0, 0, 0, 24]]);
    expect(fake.sent.map((sent) => sent.url)).toEqual([`${BASE}/videos/job%20vid%2F1`, `${BASE}/videos/job%20vid%2F1/content`]);
    expect(fake.sent[0]?.headers["authorization"]).toBe("Bearer k");
  });
});

describe("OpenRouter media: errors", () => {
  const calls: [string, Call][] = [
    ["image", (r) => r.image(imageRequest, route)],
    ["videoGet", (r) => r.videoGet("j", route)],
    ["videoContent", (r) => r.videoContent("j", route)],
    ["speech", (r) => r.speech(speechRequest, route)],
  ];

  test("a status maps to its error, retryable only for 429 and 5xx", async () => {
    const table: [number, boolean][] = [[400, false], [402, false], [404, false], [409, false], [410, false], [429, true], [500, true], [529, true]];
    for (const [status, retryable] of table) {
      for (const [name, call] of calls) {
        const { router } = binding({ status, json: { error: { code: status, message: "no" } } });
        const result = await call(router);
        expect([name, status, isAiCallError(result) && result.status, isAiCallError(result) && result.retryable]).toEqual([name, status, status, retryable]);
      }
    }
  });

  test("an answer of the wrong shape is a malformed_response request error", async () => {
    const table: [string, Call][] = [
      ["image", (r) => r.image(imageRequest, route)],
      ["imageJobGet", (r) => r.imageJobGet("j", route)],
      ["videoCreate", (r) => r.videoCreate(videoRequest, route)],
      ["transcribe", (r) => r.transcribe(sttRequest, route)],
    ];
    for (const [name, call] of table) {
      const { router } = binding({ json: { nothing: true } });
      const result = await call(router);
      expect([name, isAiCallError(result) && [result.kind, result.code]]).toEqual([name, [AiCallErrorKind.Request, AiErrorCode.MalformedResponse]]);
    }
  });
});
