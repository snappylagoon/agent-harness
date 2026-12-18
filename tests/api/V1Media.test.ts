import { describe, expect, test } from "bun:test";

import { handleV1 } from "@agent-harness/api/v1/Router";
import { HEADER_GENERATION_ID, V1Path } from "@agent-harness/api/v1/Paths";
import { AI_SCOPE_ALL, AiErrorCode, capabilities, kindById } from "@agent-harness/core";
import { ChatErrorType } from "@agent-harness/core/converters/Converter";
import type { IHost } from "@agent-harness/host";
import { ModelApiError } from "@agent-harness/host";
import { Scope } from "@agent-harness/protocol";

import { ANN } from "./Support";

// The image, video, speech and transcription routes against a scripted model API: what a route does is auth, scope, validation,
// the status, the headers and the body; the calls and the job ownership are tested in tests/host/ModelApiMedia.test.ts.

const GEN = "gen-media-1";
const JOB = { id: "job-1", polling_url: "https://example.invalid/job-1", status: "pending" };
const AUDIO = new Uint8Array([1, 2, 3, 4]);

/** What the scripted model API was asked, by method. */
type Seen = Record<string, unknown[]>;

function scripted(scopes: readonly string[], seen: Seen = {}, fail?: Error): IHost {
  const answer =
    (name: string, result: unknown) =>
    async (...args: unknown[]) => {
      (seen[name] ??= []).push(args[0]);
      if (fail !== undefined) {
        throw fail;
      }
      return { result, generationId: GEN };
    };
  const modelApi = {
    image: answer("image", { created: 1, data: [{ url: "https://example.invalid/a.png" }] }),
    imageJobCreate: answer("imageJobCreate", JOB),
    imageJobGet: answer("imageJobGet", { ...JOB, status: "completed", urls: ["https://example.invalid/a.png"] }),
    videoCreate: answer("videoCreate", JOB),
    videoGet: answer("videoGet", { ...JOB, status: "completed" }),
    videoContent: answer("videoContent", { bytes: AUDIO, contentType: "video/mp4" }),
    speech: answer("speech", { bytes: AUDIO, contentType: "audio/mpeg" }),
    transcribe: answer("transcribe", { text: "hello" }),
    listModelsOfKind: async (kind: string) => {
      (seen["listModelsOfKind"] ??= []).push(kind);
      return { data: [] };
    },
  };
  return { authenticate: async () => ({ ok: true, caller: ANN, tenant: "default", scopes, tokenId: "t1", by: "test" }), modelApi } as unknown as IHost;
}

const deps = (host: IHost, uploadBytes = 1024 * 1024) => ({ host, options: { jsonBytes: 1024 * 1024, uploadBytes, corsOrigins: [] }, closing: () => false, peer: () => null });
const AUTH = { authorization: "Bearer abc" };

async function send(host: IHost, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, uploadBytes?: number): Promise<Response> {
  const isForm = body instanceof FormData;
  return await handleV1(
    new Request(`http://x${path}`, {
      method,
      headers: { ...AUTH, ...(body === undefined || isForm ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
    }),
    deps(host, uploadBytes),
  );
}

const withJob = (path: string, id = "job-1"): string => path.replace("{jobId}", id);

describe("request validation", () => {
  const rows: [string, string, unknown][] = [
    ["images without a model", V1Path.Images, { prompt: "a cat" }],
    ["images/jobs without a model", V1Path.ImagesJobs, { prompt: "a cat" }],
    ["videos without a model", V1Path.Videos, { prompt: "a dog" }],
    ["speech without an input", V1Path.Speech, { model: "m" }],
    ["transcriptions without audio", V1Path.Transcriptions, { model: "m" }],
  ];
  test.each(rows)("%s is a 400 envelope", async (_name, path, body) => {
    const response = await send(scripted([Scope.ModelsCall]), "POST", path, body);
    expect(response.status).toBe(400);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    expect(((await response.json()) as { error: { metadata: { error_type: string } } }).error.metadata.error_type).toBe(ChatErrorType.InvalidRequest);
  });
});

describe("answers", () => {
  const json: [string, string, string, unknown, number][] = [
    ["POST images", "POST", V1Path.Images, { model: "m", prompt: "a cat" }, 200],
    ["POST images/jobs", "POST", V1Path.ImagesJobs, { model: "m", prompt: "a cat" }, 202],
    ["GET images/jobs/{jobId}", "GET", withJob(V1Path.ImagesJob), undefined, 200],
    ["POST videos", "POST", V1Path.Videos, { model: "m", prompt: "a dog" }, 202],
    ["GET videos/{jobId}", "GET", withJob(V1Path.Video), undefined, 200],
    ["POST audio/transcriptions (JSON)", "POST", V1Path.Transcriptions, { model: "m", input_audio: { data: "AAAA", format: "wav" } }, 200],
  ];
  test.each(json)("%s answers %d with the generation id of the record", async (_name, method, path, body, status) => {
    const response = await send(scripted([Scope.ModelsCall]), method, path, body);
    expect(response.status).toBe(status);
    expect(response.headers.get(HEADER_GENERATION_ID)).toBe(GEN);
    expect(response.headers.get("content-type")).toBe("application/json");
  });

  const binary: [string, string, string, unknown, string][] = [
    ["POST audio/speech", "POST", V1Path.Speech, { model: "m", input: "hi" }, "audio/mpeg"],
    ["GET videos/{jobId}/content", "GET", withJob(V1Path.VideoContent), undefined, "video/mp4"],
  ];
  test.each(binary)("%s returns the bytes with the content type of the provider", async (_name, method, path, body, type) => {
    const response = await send(scripted([Scope.ModelsCall]), method, path, body);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    expect(response.headers.get(HEADER_GENERATION_ID)).toBe(GEN);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(AUDIO);
  });

  const lists: [string, string, string][] = [
    ["images", V1Path.ImagesModels, "image"],
    ["videos", V1Path.VideosModels, "video"],
    ["speech", V1Path.SpeechModels, "speech"],
    ["transcriptions", V1Path.TranscriptionsModels, "transcription"],
  ];
  test.each(lists)("the models of %s ask the seam for that kind", async (_name, path, kind) => {
    const seen: Seen = {};
    const response = await send(scripted([Scope.ModelsCall], seen), "GET", path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
    expect(seen["listModelsOfKind"]).toEqual([kind]);
  });

  test("a job poll asks for the id of the path", async () => {
    const seen: Seen = {};
    await send(scripted([Scope.ModelsCall], seen), "GET", withJob(V1Path.Video, "abc 1"));
    expect(seen["videoGet"]).toEqual(["abc 1"]);
  });
});

describe("transcription upload", () => {
  const form = (fields: Record<string, string | string[]>, file: Blob | null = new Blob([AUDIO], { type: "audio/mpeg" })): FormData => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      for (const part of Array.isArray(value) ? value : [value]) {
        data.append(name, part);
      }
    }
    if (file !== null) {
      data.set("file", file, "talk.wav");
    }
    return data;
  };

  test("the file and the text fields reach the seam as one upload", async () => {
    const seen: Seen = {};
    const body = form({ model: "m", language: "en", diarize: "true", temperature: "0.2", "timestamp_granularities[]": ["word", "segment"], provider: JSON.stringify({ only: ["x"] }) });
    const response = await send(scripted([Scope.ModelsCall], seen), "POST", V1Path.Transcriptions, body);
    expect(response.status).toBe(200);
    const upload = seen["transcribe"]![0] as { kind: string; model: string; provider: unknown; fields: Record<string, string>; file: { bytes: Uint8Array; filename: string; contentType: string } };
    expect(upload.kind).toBe("multipart");
    expect(upload.model).toBe("m");
    expect(upload.provider).toEqual({ only: ["x"] });
    expect(upload.fields).toEqual({ language: "en", diarize: "true", temperature: "0.2", "timestamp_granularities[]": "word,segment" });
    expect(upload.file).toMatchObject({ filename: "talk.wav" });
    expect(Array.from(upload.file.bytes)).toEqual(Array.from(AUDIO));
  });

  const bad: [string, FormData][] = [
    ["no model", form({ language: "en" })],
    ["no file", form({ model: "m" }, null)],
    ["a temperature that is not a number", form({ model: "m", temperature: "warm" })],
  ];
  test.each(bad)("%s is a 400", async (_name, body) => {
    expect((await send(scripted([Scope.ModelsCall]), "POST", V1Path.Transcriptions, body)).status).toBe(400);
  });

  test("a file past the upload limit is a 413 envelope", async () => {
    const response = await send(scripted([Scope.ModelsCall]), "POST", V1Path.Transcriptions, form({ model: "m" }, new Blob([new Uint8Array(4096)])), {}, 1024);
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: { metadata: { error_type: string } } }).error.metadata.error_type).toBe(ChatErrorType.PayloadTooLarge);
  });
});

describe("scopes", () => {
  const generation = kindById("image")!.scope;
  const perception = kindById("transcription")!.scope;
  const probes: [string, string, string][] = [
    ["images", "POST", V1Path.Images],
    ["video content", "GET", withJob(V1Path.VideoContent)],
    ["speech", "POST", V1Path.Speech],
    ["transcriptions", "POST", V1Path.Transcriptions],
    ["the transcription models", "GET", V1Path.TranscriptionsModels],
  ];
  const allowed = (scope: string, probe: string): boolean => {
    if (scope === Scope.ModelsCall || scope === AI_SCOPE_ALL) {
      return true;
    }
    return scope === (probe.includes("transcription") ? perception : generation);
  };
  const rows = [Scope.ModelsCall, AI_SCOPE_ALL, generation, perception, Scope.SessionsRead].flatMap((scope) => probes.map(([name, method, path]) => [scope, name, method, path] as const));
  test.each(rows)("%s on %s", async (scope, _name, method, path) => {
    const response = await send(scripted([scope]), method, path, method === "POST" ? {} : undefined);
    // a 400 means the scope let the request in and the empty body was refused; 403 is the scope
    expect(response.status === 403).toBe(scope === Scope.SessionsRead ? true : !allowed(scope, path));
  });
});

describe("errors", () => {
  test("a provider rate limit is a 429 with Retry-After and both ids", async () => {
    const host = scripted([Scope.ModelsCall], {}, new ModelApiError(AiErrorCode.RateLimited, "slow down", 429, ChatErrorType.RateLimitExceeded, 7));
    const response = await send(host, "POST", V1Path.Speech, { model: "m", input: "hi" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
  });

  const unknown: [string, string][] = [
    ["an image job", withJob(V1Path.ImagesJob)],
    ["a video", withJob(V1Path.Video)],
    ["a video file", withJob(V1Path.VideoContent)],
  ];
  test.each(unknown)("%s that is not known is a 404 envelope", async (_name, path) => {
    const host = scripted([Scope.ModelsCall], {}, new ModelApiError(AiErrorCode.GenerationNotFound, "no job", 404, ChatErrorType.NotFound));
    const response = await send(host, "GET", path);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(404);
  });

  test("a video that is not ready is the status the provider gave", async () => {
    const host = scripted([Scope.ModelsCall], {}, new ModelApiError(AiErrorCode.InvalidRequest, "the video is not ready", 409, ChatErrorType.InvalidRequest));
    expect((await send(host, "GET", withJob(V1Path.VideoContent))).status).toBe(409);
  });
});

describe("capabilities", () => {
  test("the four kinds are served, each with its backends", () => {
    const served = Object.fromEntries(capabilities().kinds.filter((kind) => ["image", "video", "speech", "transcription"].includes(kind.id)).map((kind) => [kind.id, [kind.implemented, kind.backends]]));
    expect(served).toEqual({
      image: [true, ["openrouter"]],
      video: [true, ["openrouter"]],
      speech: [true, ["openrouter", "openai"]],
      transcription: [true, ["openrouter", "openai", "transcribe_cpp"]],
    });
  });
});
