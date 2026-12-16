import { describe, expect, test } from "bun:test";

import { AgentError, AI_PREFIX, HEADER_GENERATION_ID, createAiClient } from "@agent-harness/client-sdk/index";
import { KINDS, kindById } from "@agent-harness/core";

import { AI_PATH } from "@agent-harness/client-sdk/AiPaths";

import { stubFetch } from "./Stubs";
import type { Seen } from "./Stubs";

const suffix = (id: string, index = 0): string => kindById(id)!.paths[index]!;
const url = (path: string): string => `${AI_PREFIX}/${path}`;

const client = (answer: (seen: Seen) => Response | Promise<Response>) => {
  const stub = stubFetch(answer);
  return { sdk: createAiClient({ baseUrl: "http://host.test/", token: "tok-1", fetch: stub.fetch }), seen: stub.seen };
};

const jsonAnswer = (data: unknown = {}): Response => Response.json(data, { headers: { [HEADER_GENERATION_ID]: "gen-1", "X-Request-Id": "req-1" } });

describe("the path module equals the kinds table", () => {
  test.each([
    ["chat", AI_PATH.chat, 0],
    ["responses", AI_PATH.responses, 0],
    ["messages", AI_PATH.messages, 0],
    ["image", AI_PATH.image, 0],
    ["image", AI_PATH.imageJobs, 1],
    ["video", AI_PATH.video, 0],
    ["speech", AI_PATH.speech, 0],
    ["transcription", AI_PATH.transcription, 0],
    ["decision", AI_PATH.decision, 0],
    ["decision", AI_PATH.systemone, 1],
    ["extraction", AI_PATH.extraction, 0],
    ["embedding", AI_PATH.embedding, 0],
    ["rerank", AI_PATH.rerank, 0],
  ] as const)("%s %s", (id, path, index) => {
    expect(KINDS.find((row) => row.id === id)?.paths[index]).toBe(path);
  });
});

describe("one request per method", () => {
  type Sdk = ReturnType<typeof client>["sdk"];
  const cases: { name: string; call: (sdk: Sdk) => Promise<unknown>; verb: string; path: string; search?: string; body?: unknown }[] = [
    { name: "chat.completions.create", call: (sdk) => sdk.chat.completions.create({ model: "m" } as never), verb: "POST", path: suffix("chat"), body: { model: "m" } },
    { name: "responses.create", call: (sdk) => sdk.responses.create({ model: "m" } as never), verb: "POST", path: suffix("responses"), body: { model: "m" } },
    { name: "messages.create", call: (sdk) => sdk.messages.create({ model: "m" } as never), verb: "POST", path: suffix("messages"), body: { model: "m" } },
    { name: "embeddings.create", call: (sdk) => sdk.embeddings.create({ model: "m", input: "a" } as never), verb: "POST", path: suffix("embedding"), body: { model: "m", input: "a" } },
    { name: "embeddings.models", call: (sdk) => sdk.embeddings.models(), verb: "GET", path: `${suffix("embedding")}/models` },
    { name: "rerank.create", call: (sdk) => sdk.rerank.create({ model: "m" } as never), verb: "POST", path: suffix("rerank"), body: { model: "m" } },
    { name: "rerank.models", call: (sdk) => sdk.rerank.models(), verb: "GET", path: `${suffix("rerank")}/models` },
    { name: "decisions.create", call: (sdk) => sdk.decisions.create({ model: "m" } as never), verb: "POST", path: suffix("decision"), body: { model: "m" } },
    { name: "systemone.create", call: (sdk) => sdk.systemone.create({ model: "m" } as never), verb: "POST", path: suffix("decision", 1), body: { model: "m" } },
    { name: "extractions.create", call: (sdk) => sdk.extractions.create({ model: "m" } as never), verb: "POST", path: suffix("extraction"), body: { model: "m" } },
    { name: "images.create", call: (sdk) => sdk.images.create({ model: "m", prompt: "p" }), verb: "POST", path: suffix("image"), body: { model: "m", prompt: "p" } },
    { name: "images.models", call: (sdk) => sdk.images.models(), verb: "GET", path: `${suffix("image")}/models` },
    { name: "images.jobs.create", call: (sdk) => sdk.images.jobs.create({ model: "m", prompt: "p" }), verb: "POST", path: suffix("image", 1), body: { model: "m", prompt: "p" } },
    { name: "images.jobs.get", call: (sdk) => sdk.images.jobs.get("j 1"), verb: "GET", path: `${suffix("image", 1)}/j%201` },
    { name: "videos.create", call: (sdk) => sdk.videos.create({ model: "m", prompt: "p" }), verb: "POST", path: suffix("video"), body: { model: "m", prompt: "p" } },
    { name: "videos.get", call: (sdk) => sdk.videos.get("v1"), verb: "GET", path: `${suffix("video")}/v1` },
    { name: "videos.content", call: (sdk) => sdk.videos.content("v1"), verb: "GET", path: `${suffix("video")}/v1/content` },
    { name: "videos.models", call: (sdk) => sdk.videos.models(), verb: "GET", path: `${suffix("video")}/models` },
    { name: "speech.create", call: (sdk) => sdk.speech.create({ model: "m", input: "hi" }), verb: "POST", path: suffix("speech"), body: { model: "m", input: "hi" } },
    { name: "speech.models", call: (sdk) => sdk.speech.models(), verb: "GET", path: `${suffix("speech")}/models` },
    { name: "transcriptions.create", call: (sdk) => sdk.transcriptions.create({ model: "m" }), verb: "POST", path: suffix("transcription"), body: { model: "m" } },
    { name: "transcriptions.models", call: (sdk) => sdk.transcriptions.models(), verb: "GET", path: `${suffix("transcription")}/models` },
    { name: "models.list", call: (sdk) => sdk.models.list(), verb: "GET", path: "models" },
    { name: "models.list with a filter", call: (sdk) => sdk.models.list({ outputModalities: ["image", "audio"] }), verb: "GET", path: "models", search: "output_modalities=image%2Caudio" },
    { name: "models.endpoints", call: (sdk) => sdk.models.endpoints("acme", "big-1"), verb: "GET", path: "models/acme/big-1/endpoints" },
    { name: "capabilities.get", call: (sdk) => sdk.capabilities.get(), verb: "GET", path: "capabilities" },
    { name: "generation.get", call: (sdk) => sdk.generation.get("gen 1"), verb: "GET", path: "generation", search: "id=gen+1" },
    { name: "generation.content", call: (sdk) => sdk.generation.content("gen-1"), verb: "GET", path: "generation/content", search: "id=gen-1" },
  ];

  test.each(cases)("$name", async ({ call, verb, path, search, body }) => {
    const { sdk, seen } = client(() => jsonAnswer({ id: "x" }));
    const result = (await call(sdk)) as { generationId: string | null; requestId: string | null };
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe(verb);
    expect(seen[0]!.url.pathname).toBe(url(path));
    expect(seen[0]!.url.search).toBe(search === undefined ? "" : `?${search}`);
    expect(seen[0]!.body === null ? undefined : JSON.parse(seen[0]!.body as string)).toEqual(body);
    expect(result.generationId).toBe("gen-1");
    expect(result.requestId).toBe("req-1");
  });

  test("transcriptions.create with a plain request stays JSON", async () => {
    const { sdk, seen } = client(() => jsonAnswer({ text: "x" }));
    await sdk.transcriptions.create({ model: "m", language: "en" });
    expect(seen[0]!.headers.get("Content-Type")).toBe("application/json");
    expect(JSON.parse(seen[0]!.body as string)).toEqual({ model: "m", language: "en" });
  });

  const BYTES = new Uint8Array([1, 2, 3]);
  const uploads = [
    { name: "a Blob keeps its type and the default name", request: { model: "m", file: new Blob([BYTES], { type: "audio/wav" }) }, file: { name: "audio", type: "audio/wav" }, fields: [["model", "m"]] },
    {
      name: "bytes with a name, a type and the loose fields",
      request: { model: "m", file: BYTES, filename: "a.webm", contentType: "audio/webm", language: "en", temperature: 0.2, stream: false, timestamp_granularities: ["word", "segment"], provider: { only: ["x"] } },
      file: { name: "a.webm", type: "audio/webm" },
      fields: [["model", "m"], ["language", "en"], ["temperature", "0.2"], ["stream", "false"], ["timestamp_granularities[]", "word"], ["timestamp_granularities[]", "segment"], ["provider", '{"only":["x"]}']],
    },
  ] as const;

  test.each(uploads)("transcriptions.create upload: $name", async ({ request, file, fields }) => {
    let sent: { init: RequestInit } | undefined;
    const fetch = async (_input: string, init: RequestInit = {}): Promise<Response> => {
      sent = { init };
      return jsonAnswer({ text: "x" });
    };
    const sdk = createAiClient({ baseUrl: "http://host.test", token: "tok-1", fetch });
    await sdk.transcriptions.create(request);
    const headers = new Headers(sent!.init.headers);
    expect(headers.get("Authorization")).toBe("Bearer tok-1");
    expect(headers.has("Content-Type")).toBe(false);
    const form = sent!.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const part = form.get("file") as File;
    expect({ name: part.name, type: part.type, bytes: [...new Uint8Array(await part.arrayBuffer())] }).toEqual({ ...file, bytes: [1, 2, 3] });
    expect([...form.entries()].filter(([key]) => key !== "file")).toEqual(fields.map(([key, value]) => [key, value]));
    expect(new Response(form).headers.get("Content-Type")).toMatch(/^multipart\/form-data; boundary=/);
  });

  test("speech returns the bytes and the media type", async () => {
    const { sdk } = client(() => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg", [HEADER_GENERATION_ID]: "gen-2" } }));
    const { data, generationId } = await sdk.speech.create({ model: "m", input: "hi" });
    expect([...data.bytes]).toEqual([1, 2, 3]);
    expect(data.contentType).toBe("audio/mpeg");
    expect(generationId).toBe("gen-2");
  });
});

describe("auth and errors", () => {
  test("the token function is called for every request and sent as a bearer", async () => {
    const stub = stubFetch(() => jsonAnswer());
    let count = 0;
    const sdk = createAiClient({ baseUrl: "http://host.test", token: () => `t${++count}`, fetch: stub.fetch });
    await sdk.capabilities.get();
    await sdk.capabilities.get();
    expect(stub.seen.map((entry) => entry.headers.get("Authorization"))).toEqual(["Bearer t1", "Bearer t2"]);
  });

  test.each([
    { name: "a reason in the metadata is the code", status: 501, error: { code: 501, message: "not yet", metadata: { error_type: "server_error", reason: "kind_not_implemented" } }, code: "kind_not_implemented" },
    { name: "else the error type", status: 429, error: { code: 429, message: "slow down", metadata: { error_type: "rate_limit_exceeded" } }, code: "rate_limit_exceeded" },
    { name: "else the status", status: 400, error: { code: 400, message: "bad" }, code: "400" },
  ])("$name", async ({ status, error, code }) => {
    const { sdk } = client(() => Response.json({ error }, { status, headers: { "X-Request-Id": "req-9" } }));
    const failure = await sdk.chat.completions.create({ model: "m" } as never).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(AgentError);
    expect(failure).toMatchObject({ code, status, message: error.message, requestId: "req-9" });
  });

  test("an answer without an envelope is bad_response", async () => {
    const { sdk } = client(() => new Response("boom", { status: 502 }));
    await expect(sdk.capabilities.get()).rejects.toMatchObject({ code: "bad_response", status: 502 });
  });
});

describe("streaming", () => {
  const sse = (text: string): Response => new Response(text, { headers: { "Content-Type": "text/event-stream", [HEADER_GENERATION_ID]: "gen-3" } });

  test("chunks arrive parsed, comments are skipped and [DONE] ends the stream", async () => {
    const { sdk, seen } = client(() => sse(': keep-alive\n\ndata: {"n":1}\n\ndata: {"n":2}\r\n\r\ndata: [DONE]\n\ndata: {"n":3}\n\n'));
    const stream = await sdk.chat.completions.stream({ model: "m" } as never);
    const chunks: unknown[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([{ n: 1 }, { n: 2 }]);
    expect(stream.generationId).toBe("gen-3");
    expect(JSON.parse(seen[0]!.body as string)).toEqual({ model: "m", stream: true });
    expect(seen[0]!.headers.get("Accept")).toBe("text/event-stream");
  });

  test("a frame that is not JSON raises bad_response", async () => {
    const { sdk } = client(() => sse("data: {oops\n\n"));
    const stream = await sdk.messages.stream({ model: "m" } as never);
    await expect((async () => { for await (const _ of stream) { /* drain */ } })()).rejects.toMatchObject({ code: "bad_response" });
  });

  test("an error before the stream starts throws from stream()", async () => {
    const { sdk } = client(() => Response.json({ error: { code: 403, message: "no" } }, { status: 403 }));
    await expect(sdk.responses.stream({ model: "m" } as never)).rejects.toMatchObject({ status: 403 });
  });
});

describe("job polling", () => {
  const sequence = (statuses: readonly string[]) => {
    let index = 0;
    return client(() => jsonAnswer({ id: "v1", status: statuses[Math.min(index++, statuses.length - 1)] }));
  };

  test("wait polls until the job is terminal", async () => {
    const { sdk, seen } = sequence(["queued", "in_progress", "completed"]);
    const { data } = await sdk.videos.wait("v1", { intervalMs: 1 });
    expect(data.status).toBe("completed");
    expect(seen).toHaveLength(3);
    expect(seen.every((entry) => entry.url.pathname === url(`${suffix("video")}/v1`))).toBe(true);
  });

  test("a failed job is terminal too: the caller reads the status", async () => {
    const { sdk } = sequence(["failed"]);
    expect((await sdk.images.jobs.wait("j1", { intervalMs: 1 })).data.status).toBe("failed");
  });

  test("the timeout raises poll_timeout", async () => {
    const { sdk } = sequence(["queued"]);
    await expect(sdk.videos.wait("v1", { intervalMs: 5, timeoutMs: 20 })).rejects.toMatchObject({ code: "poll_timeout" });
  });

  test("an abort stops the wait", async () => {
    const { sdk } = sequence(["queued"]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    await expect(sdk.videos.wait("v1", { intervalMs: 1000, signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
  });
});
