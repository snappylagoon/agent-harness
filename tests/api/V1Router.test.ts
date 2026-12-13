import { describe, expect, test } from "bun:test";

import { handleV1, isV1Path, matchV1 } from "@agent-harness/api/v1/Router";
import { HEADER_GENERATION_ID, HEADER_REQUEST_ID, V1Path, V1RouteId } from "@agent-harness/api/v1/Paths";
import { v1Failure } from "@agent-harness/api/v1/Errors";
import { SSE_DONE, SSE_KEEP_ALIVE, sseBody, sseData } from "@agent-harness/api/v1/Sse";
import { AiErrorCode, RESERVED_KINDS } from "@agent-harness/core";
import { ChatErrorType } from "@agent-harness/core/converters/Converter";
import type { IHost } from "@agent-harness/host";
import { ModelApiError } from "@agent-harness/host";
import { AI_PREFIX, HARNESS_PREFIX, Scope, WireErrorCode } from "@agent-harness/protocol";
import { ApiError } from "@agent-harness/api";
import { ZodError } from "zod";

import { ANN } from "./Support";

const NOTHING = `${AI_PREFIX}/nothing`;
/** The prefixes the model routes had before they moved under the model API prefix, built without a literal. */
const OLD_PREFIX = AI_PREFIX.replace(/\/ai$/, "");
const ALPHA_PREFIX = OLD_PREFIX.replace(/\/v1$/, "/alpha");

describe("path matching", () => {
  const rows: [string, string, string | null][] = [
    ["POST", V1Path.ChatCompletions, V1RouteId.Chat],
    ["POST", V1Path.Responses, V1RouteId.Responses],
    ["POST", V1Path.Messages, V1RouteId.Messages],
    ["POST", V1Path.Embeddings, V1RouteId.Embeddings],
    ["GET", V1Path.EmbeddingsModels, V1RouteId.EmbeddingsModels],
    ["POST", V1Path.Rerank, V1RouteId.Rerank],
    ["GET", V1Path.RerankModels, V1RouteId.RerankModels],
    ["POST", V1Path.Extractions, V1RouteId.Extractions],
    ["POST", V1Path.Images, V1RouteId.Images],
    ["POST", V1Path.ImagesJobs, V1RouteId.ImagesJobs],
    ["GET", V1Path.ImagesJob.replace("{jobId}", "j1"), V1RouteId.ImagesJob],
    ["GET", V1Path.ImagesModels, V1RouteId.ImagesModels],
    ["POST", V1Path.Videos, V1RouteId.Videos],
    ["GET", V1Path.Video.replace("{jobId}", "j1"), V1RouteId.Video],
    ["GET", V1Path.VideoContent.replace("{jobId}", "j1"), V1RouteId.VideoContent],
    ["GET", V1Path.VideosModels, V1RouteId.VideosModels],
    ["POST", V1Path.Speech, V1RouteId.Speech],
    ["GET", V1Path.SpeechModels, V1RouteId.SpeechModels],
    ["POST", V1Path.Transcriptions, V1RouteId.Transcriptions],
    ["GET", V1Path.TranscriptionsModels, V1RouteId.TranscriptionsModels],
    ["GET", V1Path.Capabilities, V1RouteId.Capabilities],
    ["POST", V1Path.Systemone, V1RouteId.Systemone],
    ["POST", V1Path.Decisions, V1RouteId.Decisions],
    ["GET", V1Path.Models, V1RouteId.Models],
    ["GET", `${V1Path.Models}/anthropic/claude-sonnet/endpoints`, V1RouteId.ModelEndpoints],
    ["GET", V1Path.Generation, V1RouteId.Generation],
    ["GET", V1Path.GenerationContent, V1RouteId.GenerationContent],
    ["GET", NOTHING, null],
    ["POST", `${OLD_PREFIX}/chat/completions`, null],
    ["POST", `${OLD_PREFIX}/systemone`, null],
    ["POST", `${ALPHA_PREFIX}/decisions`, null],
    ["GET", `${V1Path.Models}/anthropic/endpoints`, null],
  ];
  test.each(rows)("%s %s", (method, path, id) => {
    const found = matchV1(method, path);
    expect<string | null>(found !== null && "route" in found ? found.route.id : null).toBe(id);
  });

  test("author and slug are separate segments", () => {
    const found = matchV1("GET", `${V1Path.Models}/google/gemini-2.5/endpoints`);
    expect(found !== null && "route" in found ? found.params : null).toEqual({ author: "google", slug: "gemini-2.5" });
  });

  test("a known path with another verb lists the verbs it has", () => {
    expect(matchV1("GET", V1Path.ChatCompletions)).toEqual({ allowed: ["POST"] });
    expect(isV1Path(V1Path.ChatCompletions)).toBe(true);
    expect(isV1Path(`${HARNESS_PREFIX}/sessions`)).toBe(false);
    expect(isV1Path(`${OLD_PREFIX}/chat/completions`)).toBe(false);
  });
});

describe("error envelope", () => {
  const rows: [string, unknown, number, string][] = [
    ["a refusal of the seam", new ModelApiError(AiErrorCode.ModelNotAllowed, "no", 403, ChatErrorType.PermissionDenied), 403, ChatErrorType.PermissionDenied],
    ["a daily limit", new ModelApiError(AiErrorCode.DailySpendReached, "spent", 402, ChatErrorType.PaymentRequired), 402, ChatErrorType.PaymentRequired],
    ["a missing token", new ApiError(WireErrorCode.Unauthenticated, "a bearer token is required"), 401, ChatErrorType.Authentication],
    ["a body too large", new ApiError(WireErrorCode.PayloadTooLarge, "too big"), 413, ChatErrorType.PayloadTooLarge],
    ["a schema mismatch", new ZodError([{ code: "custom", path: ["model"], message: "required" }]), 400, ChatErrorType.InvalidRequest],
    ["a code of the seam", { code: AiErrorCode.GenerationNotFound, message: "none" }, 404, ChatErrorType.NotFound],
    ["a limit code of the seam", { code: AiErrorCode.RateLimited, message: "slow" }, 429, ChatErrorType.RateLimitExceeded],
    ["an unexpected failure", new Error("secret detail"), 500, ChatErrorType.Server],
  ];
  test.each(rows)("%s", (_name, error, status, type) => {
    const failure = v1Failure(error);
    expect(failure.status).toBe(status);
    expect(failure.body.error.code).toBe(status);
    expect(failure.body.error.metadata?.["error_type"]).toBe(type);
    expect(JSON.stringify(failure.body)).not.toContain("secret detail");
  });

  test("a rate limit carries Retry-After", () => {
    expect(v1Failure(new ModelApiError(AiErrorCode.RateLimited, "slow", 429, ChatErrorType.RateLimitExceeded, 7)).retryAfterSeconds).toBe(7);
  });
});

describe("the SSE framer", () => {
  const read = async (stream: ReadableStream<Uint8Array>): Promise<string> => await new Response(stream).text();

  test("data frames, then [DONE]", async () => {
    const chunks = [{ a: 1 }, { a: 2 }];
    const source = (async function* () {
      yield* chunks;
    })();
    expect(await read(sseBody(source, { keepAliveMs: 0, errorChunk: () => null }))).toBe(`${sseData({ a: 1 })}${sseData({ a: 2 })}${SSE_DONE}`);
  });

  test("a failure after the start is one error chunk, then [DONE]", async () => {
    const source = (async function* () {
      yield { a: 1 };
      throw new Error("boom");
    })();
    const text = await read(sseBody(source, { keepAliveMs: 0, errorChunk: () => ({ error: { code: 500 } }) }));
    expect(text).toBe(`${sseData({ a: 1 })}${sseData({ error: { code: 500 } })}${SSE_DONE}`);
  });

  test("a keep-alive comment is sent when the model is silent for a tick, none when data flowed", async () => {
    let tick: () => void = () => undefined;
    let release: (value: IteratorResult<unknown>) => void = () => undefined;
    let waits = 0;
    const source: AsyncIterator<unknown> = {
      next: () => {
        waits += 1;
        return waits === 1 ? Promise.resolve({ done: false, value: { a: 1 } }) : new Promise((resolve) => (release = resolve));
      },
    };
    const stream = sseBody(source, {
      keepAliveMs: 15_000,
      errorChunk: () => null,
      timers: { setInterval: (callback) => ((tick = callback), 1), clearInterval: () => undefined },
    });
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(sseData({ a: 1 }));
    tick(); // data was written since the last tick: quiet
    tick(); // silent for a whole tick: a comment
    expect(decoder.decode((await reader.read()).value)).toBe(SSE_KEEP_ALIVE);
    release({ done: true, value: undefined });
    expect(decoder.decode((await reader.read()).value)).toBe(SSE_DONE);
    expect((await reader.read()).done).toBe(true);
  });

  test("cancelling the body returns the source", async () => {
    let returned = false;
    const source: AsyncIterator<unknown> = {
      next: () => new Promise(() => undefined),
      return: async () => {
        returned = true;
        return { done: true, value: undefined };
      },
    };
    const reader = sseBody(source, { keepAliveMs: 0, errorChunk: () => null }).getReader();
    await reader.cancel();
    expect(returned).toBe(true);
  });
});

const authed = (scopes: readonly string[]): IHost =>
  ({
    authenticate: async () => ({ ok: true, caller: ANN, tenant: "default", scopes, tokenId: "t1", by: "test" }),
    modelApi: {},
  }) as unknown as IHost;
const deps = (host: IHost, closing = false) => ({ host, options: { jsonBytes: 1024, uploadBytes: 1024, corsOrigins: [] }, closing: () => closing, peer: () => null });

describe("handleV1", () => {
  const call = async (host: IHost, method: string, path: string, headers: Record<string, string> = {}, closing = false): Promise<Response> =>
    await handleV1(new Request(`http://x${path}`, { method, headers }), deps(host, closing));

  const rows: [string, string, string, Record<string, string>, boolean, number][] = [
    ["an unknown path", "GET", NOTHING, {}, false, 404],
    ["a wrong verb", "GET", V1Path.ChatCompletions, {}, false, 405],
    ["no token", "POST", V1Path.ChatCompletions, {}, false, 401],
    ["a token without the scope", "POST", V1Path.ChatCompletions, { authorization: "Bearer abc" }, false, 403],
    ["a stopping server", "POST", V1Path.ChatCompletions, { authorization: "Bearer abc" }, true, 503],
  ];
  test.each(rows)("%s answers %d with both ids", async (_name, method, path, headers, closing, status) => {
    const response = await call(authed([Scope.SessionsRead]), method, path, headers, closing);
    expect(response.status).toBe(status);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    expect(response.headers.get(HEADER_REQUEST_ID)).not.toBeNull();
    const body = (await response.json()) as { error: { code: number } };
    expect(body.error.code).toBe(status);
  });

  test("a request id sent is echoed", async () => {
    const response = await call(authed([Scope.ModelsCall]), "GET", NOTHING, { "x-request-id": "req-1" });
    expect(response.headers.get(HEADER_REQUEST_ID)).toBe("req-1");
  });

  test("a body that is not the spec's shape is a 400 envelope", async () => {
    const host = authed([Scope.ModelsCall]);
    const response = await handleV1(new Request(`http://x${V1Path.ChatCompletions}`, { method: "POST", headers: { authorization: "Bearer abc", "content-type": "application/json" }, body: "{}" }), deps(host));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { metadata: { error_type: string } } }).error.metadata.error_type).toBe(ChatErrorType.InvalidRequest);
  });
});

describe("reserved kinds", () => {
  const rows = RESERVED_KINDS.map((row) => [row.id, `${AI_PREFIX}/${row.paths[0]}`] as const);
  const post = async (path: string, token: string | null): Promise<Response> => {
    const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` };
    return await handleV1(new Request(`http://x${path}`, { method: "POST", headers }), deps(authed([Scope.ModelsCall])));
  };

  test.each(rows)("%s is 501 kind_not_implemented", async (_id, path) => {
    const response = await post(path, "abc");
    expect(response.status).toBe(501);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    const body = (await response.json()) as { error: { code: number; metadata: { reason: string } } };
    expect(body.error.code).toBe(501);
    expect(body.error.metadata.reason).toBe(AiErrorCode.KindNotImplemented);
  });

  test("a sub-resource of a reserved path is 501 too", async () => {
    expect((await post(`${AI_PREFIX}/${RESERVED_KINDS[0]!.paths[0]}/x`, "abc")).status).toBe(501);
  });

  test("an anonymous caller gets 401, not 501", async () => {
    expect((await post(`${AI_PREFIX}/${RESERVED_KINDS[0]!.paths[0]}`, null)).status).toBe(401);
  });
});
