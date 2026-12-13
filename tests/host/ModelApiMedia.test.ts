import { describe, expect, test } from "bun:test";

import { AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import type { AiCallError, MediaAnswer } from "@agent-harness/core";
import { GENERATION_ID_PREFIX, InMemoryModelApiRecords, ModelApi, ModelApiError, ModelApiKind } from "@agent-harness/host/ModelApi";
import type { IModelApiClient, ModelApiContext } from "@agent-harness/host/ModelApi";
import type { ModelOffering } from "@agent-harness/host/methods/Models";
import { zImageModelsListResponse, zSpeechModelsListResponse, zTranscriptionModelsListResponse, zVideoModelsListResponse } from "@agent-harness/openrouter";
import { Scope } from "@agent-harness/protocol/Scopes";

// The media calls of the model API seam over a fake client: records, job ownership, the generation id of a poll, the kind model lists.

const caller = AiCallerSchema.parse({ id: "svc", kind: "service" });
const ctx = (extra: Partial<ModelApiContext> = {}): ModelApiContext => ({ caller, tenant: "acme", tokenId: "tok1", scopes: [Scope.ModelsCall], ...extra });

const answer = <T>(result: T): MediaAnswer<T> => ({ result, providerId: "openrouter", model: "vendor/m" });
const failure = { kind: "request", code: "invalid_request", message: "bad", retryable: false, partial: null, status: 400 } as AiCallError;
const usage = { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8, cost: 0.04 };

class SpyRecords extends InMemoryModelApiRecords {
  readonly puts: unknown[] = [];
  override async put(record: Parameters<InMemoryModelApiRecords["put"]>[0]): Promise<void> {
    this.puts.push(record);
    await super.put(record);
  }
}

type Calls = { name: string; args: unknown[] }[];

function fake(overrides: Partial<IModelApiClient> = {}): IModelApiClient & { calls: Calls } {
  const calls: Calls = [];
  const note =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      calls.push({ name, args });
      return fn(...args);
    };
  return {
    calls,
    imageWire: note("imageWire", async () => answer({ created: 1, data: [{ url: "https://x/i.png" }], usage })),
    imageJobCreate: note("imageJobCreate", async () => answer({ id: "job-i", polling_url: "/p", status: "pending" })),
    imageJobGet: note("imageJobGet", async () => answer({ id: "job-i", polling_url: "/p", status: "completed", urls: ["https://x/i.png"], usage })),
    videoCreate: note("videoCreate", async () => answer({ id: "job-v", polling_url: "/p", status: "pending" })),
    videoGet: note("videoGet", async () => answer({ id: "job-v", polling_url: "/p", status: "completed", usage: { cost: 0.5 } })),
    videoContent: note("videoContent", async () => answer({ bytes: new Uint8Array([1, 2, 3]), contentType: "video/mp4" })),
    speechWire: note("speechWire", async () => answer({ bytes: new Uint8Array([9]), contentType: "audio/mpeg" })),
    transcribeWire: note("transcribeWire", async () => answer({ text: "hello", usage: { input_tokens: 4, output_tokens: 2, cost: 0.01 } })),
    ...overrides,
  } as unknown as IModelApiClient & { calls: Calls };
}

const offering = (id: string, input: string[], output: string[]): ModelOffering =>
  ({
    address: `openrouter:${id}`,
    providerId: "openrouter",
    modelId: id,
    name: id,
    labModel: { id, name: id, description: "a model", isModerated: false },
    capabilities: { input: { modalities: new Set(input), maxTokens: 100, parameters: new Set() }, output: { modalities: new Set(output), maxTokens: 10 } },
    pricing: { prompt: "0", completion: "0" },
    enabled: true,
  }) as unknown as ModelOffering;

function api(client = fake(), records = new InMemoryModelApiRecords()): ModelApi {
  return new ModelApi({
    client,
    records,
    offerings: async () => [offering("chat-a", ["text"], ["text"]), offering("img-a", ["text"], ["image"]), offering("vid-a", ["text"], ["video"]), offering("tts-a", ["text"], ["audio"]), offering("stt-a", ["audio"], ["text"])],
  });
}

async function refusal(work: () => Promise<unknown>): Promise<ModelApiError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof ModelApiError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

const image = { model: "vendor/m", prompt: "a cat" };
const video = { model: "vendor/m", prompt: "a cat walking" };
const speech = { model: "vendor/m", input: "hi", voice: "alloy" };
const transcription = { model: "vendor/m", input_audio: { data: "AAAA", format: "wav" } };

describe("a media call", () => {
  const cases: [string, ModelApiKind, (seam: ModelApi, c: ModelApiContext) => Promise<unknown>, keyof IModelApiClient][] = [
    ["image", ModelApiKind.Image, (s, c) => s.image(image, c), "imageWire"],
    ["image job", ModelApiKind.ImageJob, (s, c) => s.imageJobCreate(image, c), "imageJobCreate"],
    ["video", ModelApiKind.Video, (s, c) => s.videoCreate(video, c), "videoCreate"],
    ["speech", ModelApiKind.Speech, (s, c) => s.speech(speech, c), "speechWire"],
    ["transcription", ModelApiKind.Transcription, (s, c) => s.transcribe(transcription as never, c), "transcribeWire"],
  ];

  test.each(cases)("%s leaves one ok record with its generation id", async (_name, kind, run) => {
    const records = new InMemoryModelApiRecords();
    const out = (await run(api(fake(), records), ctx())) as { generationId: string };
    expect(out.generationId.startsWith(GENERATION_ID_PREFIX)).toBe(true);
    expect(await records.get("acme", out.generationId)).toMatchObject({ kind, status: "ok", model: "vendor/m" });
  });

  test.each(cases)("%s leaves one failed record and throws the provider's status", async (_name, kind, run, method) => {
    const records = new SpyRecords();
    const seam = api(fake({ [method]: async () => failure } as Partial<IModelApiClient>), records);
    const error = await refusal(() => run(seam, ctx()));
    expect(error.status).toBe(400);
    expect(records.puts).toMatchObject([{ kind, status: "failed", errorCode: "invalid_request" }]);
  });

  test.each(cases)("%s needs the models:call scope", async (_name, _kind, run) => {
    expect((await refusal(() => run(api(), ctx({ scopes: [] })))).code).toBe(AiErrorCode.ForbiddenScope);
  });

  test("an image with stream true is a 400 before any call", async () => {
    const client = fake();
    expect((await refusal(() => api(client).image({ ...image, stream: true }, ctx()))).status).toBe(400);
    expect(client.calls).toHaveLength(0);
  });

  test("the cost of an image and of a transcription lands in the record", async () => {
    const records = new InMemoryModelApiRecords();
    const seam = api(fake(), records);
    await seam.image(image, ctx());
    await seam.transcribe(transcription as never, ctx());
    expect(await records.spentSince("tok1", new Date(0))).toBeCloseTo(0.05);
  });

  test("a multipart upload is kept without its bytes", async () => {
    const records = new InMemoryModelApiRecords();
    const upload = { kind: "multipart" as const, model: "vendor/m", file: { bytes: new Uint8Array(100), contentType: "audio/wav", filename: "a.wav" }, fields: {} };
    const out = await api(fake(), records).transcribe(upload, ctx());
    expect(JSON.stringify((await records.get("acme", out.generationId))?.request)).not.toContain("\"0\":0");
  });
});

describe("a job", () => {
  test("is polled at the provider that created it and answers the creating generation id", async () => {
    const client = fake();
    const seam = api(client);
    const created = await seam.videoCreate(video, ctx());
    const polled = await seam.videoGet("job-v", ctx());
    expect(polled.generationId).toBe(created.generationId);
    expect(client.calls.find((c) => c.name === "videoGet")?.args.slice(0, 2)).toEqual(["openrouter:vendor/m", "job-v"]);
    const content = await seam.videoContent("job-v", ctx());
    expect(content.generationId).toBe(created.generationId);
    expect(content.result.contentType).toBe("video/mp4");
  });

  test("adds its final cost to the creating record when a poll first sees it completed", async () => {
    const records = new InMemoryModelApiRecords();
    const seam = api(fake(), records);
    const created = await seam.videoCreate(video, ctx());
    await seam.videoGet("job-v", ctx());
    await seam.videoGet("job-v", ctx());
    expect((await records.get("acme", created.generationId))?.costUsd).toBe(0.5);
  });

  test("an image job is polled the same way", async () => {
    const seam = api();
    const created = await seam.imageJobCreate(image, ctx());
    expect((await seam.imageJobGet("job-i", ctx())).generationId).toBe(created.generationId);
  });

  test.each([
    ["an unknown id", "job-none", ctx()],
    ["another tenant", "job-v", ctx({ tenant: "other" })],
    ["another token", "job-v", ctx({ tokenId: "tok2" })],
  ])("%s is a 404 and asks no provider", async (_name, jobId, caller2) => {
    const client = fake();
    const seam = api(client);
    await seam.videoCreate(video, ctx());
    for (const read of [() => seam.videoGet(jobId, caller2), () => seam.videoContent(jobId, caller2)]) {
      const error = await refusal(read);
      expect(error.status).toBe(404);
    }
    expect(client.calls.map((c) => c.name)).toEqual(["videoCreate"]);
  });

  test("a video id is not an image job id", async () => {
    const seam = api();
    await seam.videoCreate(video, ctx());
    expect((await refusal(() => seam.imageJobGet("job-v", ctx()))).status).toBe(404);
  });
});

describe("the model lists of the media kinds", () => {
  const lists = [
    ["image", ModelApiKind.Image, zImageModelsListResponse, "img-a"],
    ["video", ModelApiKind.Video, zVideoModelsListResponse, "vid-a"],
    ["speech", ModelApiKind.Speech, zSpeechModelsListResponse, "tts-a"],
    ["transcription", ModelApiKind.Transcription, zTranscriptionModelsListResponse, "stt-a"],
  ] as const;

  test.each(lists)("%s lists only its models, in the spec's shape", async (_name, kind, schema, id) => {
    const body = await api().listModelsOfKind(kind, {}, ctx());
    expect(schema.safeParse(body).success).toBe(true);
    expect((body.data as { id: string }[]).map((item) => item.id)).toEqual([id]);
  });

  test("a token's allowed models narrow the list", async () => {
    const body = await api().listModelsOfKind(ModelApiKind.Image, {}, ctx({ limits: { allowedModels: ["nothing/*"] } as never }));
    expect(body.data).toEqual([]);
  });
});
