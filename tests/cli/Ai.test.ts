import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HEADER_GENERATION_ID, createAiClient } from "@agent-harness/client-sdk";
import { EXIT } from "@agent-harness/cli";

import { SERVER, cli } from "./Support";

type Seen = { url: string; method: string; body: unknown; signal: AbortSignal | null | undefined };

const sse = (...chunks: unknown[]): Response =>
  new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), "data: [DONE]\n\n"].join(""), { headers: { "Content-Type": "text/event-stream", [HEADER_GENERATION_ID]: "gen-7" } });

const bytesOf = (text: string, type: string): Response => new Response(new TextEncoder().encode(text), { headers: { "Content-Type": type } });

const PNG = Buffer.from("PNGDATA").toString("base64");

/** The kinds table the fake serves: chat and embedding and speech work, video does not. */
const KINDS = [
  { id: "chat", category: "text", paths: ["chat/completions"], scope: "ai", implemented: true, stream: true, async: false, backends: [], blocker: null },
  { id: "embedding", category: "vector", paths: ["embeddings"], scope: "ai", implemented: true, stream: false, async: false, backends: [], blocker: null },
  { id: "speech", category: "media", paths: ["audio/speech"], scope: "ai", implemented: true, stream: false, async: false, backends: [], blocker: null },
  { id: "video", category: "media", paths: ["videos"], scope: "ai", implemented: false, stream: false, async: true, backends: [], blocker: "no provider" },
];

/** An AiClient over a fake fetch: the answer is chosen by the route; every call is recorded. `statuses` are the job statuses a poll returns in turn. */
function fakeAi(seen: Seen[] = [], statuses: string[] = ["queued", "completed"]) {
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const method = init?.method ?? "GET";
    seen.push({ url: input, method, body, signal: init?.signal });
    const route = input.slice(input.indexOf("/ai/") + 4).split("?")[0]!;
    const ids = { headers: { [HEADER_GENERATION_ID]: "gen-7" } };
    switch (true) {
      case route === "capabilities":
        return Response.json({ kinds: KINDS });
      case route === "generation/content":
        return Response.json({ data: { prompt: "p", answer: "a" } });
      case route === "generation":
        return Response.json({ data: { id: "gen-7", model: "acme/big" } });
      case route === "models/acme/big/endpoints":
        return Response.json({ data: { id: "acme/big", endpoints: [] } });
      case route.endsWith("/models"):
        return Response.json({ data: [{ id: `kind/${route.split("/")[0]}`, name: "Kind model" }] });
      case route === "models":
        return Response.json({ data: [{ id: "acme/big", name: "Big", context_length: 200000 }] });
      case route === "embeddings":
        return Response.json({ object: "list", model: "acme/embed", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }] });
      case route === "rerank":
        return Response.json({ model: "acme/rank", results: [{ index: 1, relevance_score: 0.9, document: { text: "second" } }] });
      case route === "decisions" || route === "systemone":
        return Response.json({ model: "acme/big", answers: { question: { type: "choice", choice: "polite" } } });
      case route === "extractions":
        return Response.json({ model: "acme/big", fields: { name: "Ada" } });
      case route === "responses":
        return body.stream === true
          ? sse({ type: "response.output_text.delta", delta: "Hel" }, { type: "response.output_text.delta", delta: "lo" })
          : Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "Hello" }] }] }, ids);
      case route === "messages":
        return body.stream === true
          ? sse({ type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } }, { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } })
          : Response.json({ content: [{ type: "text", text: "Hello" }] }, ids);
      case route === "images":
        return Response.json({ data: body.prompt === "urls" ? [{ url: "http://img/1.png" }] : Array.from({ length: body.n ?? 1 }, () => ({ b64_json: PNG })) });
      case route === "images/jobs":
        return Response.json({ id: "job-1", status: "queued" });
      case route === "images/jobs/job-1" || route === "videos/vid-1":
        return Response.json({ id: route.split("/").pop() === "job-1" ? "job-1" : "vid-1", status: statuses.length > 1 ? statuses.shift() : statuses[0] });
      case route === "videos":
        return Response.json({ id: "vid-1", status: "queued" });
      case route === "videos/vid-1/content":
        return bytesOf("VIDEO", "video/mp4");
      case route === "audio/speech":
        return bytesOf("AUDIO", "audio/mpeg");
      case route === "audio/transcriptions":
        return Response.json({ text: "hello there" });
      default:
        return body?.stream === true
          ? sse({ choices: [{ delta: { content: "Hel" } }] }, { choices: [{ delta: { content: "lo" } }] })
          : Response.json({ choices: [{ message: { content: "Hello" } }] }, ids);
    }
  };
  return createAiClient({ baseUrl: "http://harness.test", token: "t", fetch });
}

const dir = mkdtempSync(join(tmpdir(), "agha-ai-"));
const at = (name: string): string => join(dir, name);

{
  writeFileSync(at("docs.json"), JSON.stringify(["first", "second"]));
  writeFileSync(at("docs.txt"), "first\nsecond\n");
  writeFileSync(at("fields.json"), JSON.stringify({ name: { type: "text" } }));
  writeFileSync(at("body.json"), JSON.stringify({ model: "acme/big", state: "s", fields: { age: { type: "number" } } }));
  writeFileSync(at("question.txt"), "from a file");
  writeFileSync(at("talk.mp3"), "AUDIOBYTES");
  writeFileSync(at("talk"), "AUDIOBYTES");
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function run(argv: readonly string[], options: { stdin?: string[]; statuses?: string[]; signal?: AbortSignal; stdoutIsTty?: boolean } = {}) {
  const seen: Seen[] = [];
  const ran = await cli([...argv, ...SERVER], { ai: fakeAi(seen, options.statuses), ...options });
  return { ...ran, seen, last: seen.at(-1) };
}

describe("agha ai: reading", () => {
  test.each([
    { name: "models", argv: ["ai", "models"], out: ["acme/big", "Big", "200000"] },
    { name: "models --kind embedding", argv: ["ai", "models", "--kind", "embedding"], out: ["kind/embeddings", "Kind model"] },
    { name: "models --kind video", argv: ["ai", "models", "--kind", "video"], out: ["kind/videos"] },
    { name: "models endpoints", argv: ["ai", "models", "endpoints", "acme/big"], out: ['"id": "acme/big"'] },
    { name: "capabilities", argv: ["ai", "capabilities"], out: ["chat", "text", "yes", "video", "no", "no provider"] },
    { name: "generation", argv: ["ai", "generation", "gen-7"], out: ['"id": "gen-7"'] },
    { name: "generation --content", argv: ["ai", "generation", "gen-7", "--content"], out: ['"answer": "a"'] },
  ])("$name", async ({ argv, out }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.ok);
    for (const text of out) {
      expect(ran.out).toContain(text);
    }
  });

  test("models passes the modality filter", async () => {
    const ran = await run(["ai", "models", "--modality", "image"]);
    expect(ran.last?.url).toContain("output_modalities=image");
  });

  test.each([
    { name: "an unknown kind", argv: ["ai", "models", "--kind", "bogus"], err: "use one of text, other, embedding" },
    { name: "a model that is not author/slug", argv: ["ai", "models", "endpoints", "big"], err: "author/slug" },
  ])("usage error: $name", async ({ argv, err }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain(err);
  });

  test.each([
    { name: "--local", argv: ["ai", "models", "--local", "--plugins", "p.yaml"], withAi: true },
    { name: "a connection without a model API client", argv: ["ai", "models", ...SERVER], withAi: false },
  ])("refused without a server: $name", async ({ argv, withAi }) => {
    const ran = await cli(argv, withAi ? { ai: fakeAi() } : {});
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain("needs a server");
  });
});

describe("agha ai: text kinds", () => {
  test.each([
    { name: "chat streams by default", argv: ["ai", "chat", "--model", "acme/big", "say", "hi"], out: "Hello\n", err: "generation gen-7" },
    { name: "chat without a stream", argv: ["ai", "chat", "--stream=false", "hi"], out: "Hello\n", err: "generation gen-7" },
    { name: "responses streams by default", argv: ["ai", "responses", "hi"], out: "Hello\n", err: "generation" },
    { name: "responses without a stream", argv: ["ai", "responses", "--stream=false", "hi"], out: "Hello\n", err: "generation gen-7" },
    { name: "messages streams by default", argv: ["ai", "messages", "hi"], out: "Hello\n", err: "" },
    { name: "messages without a stream", argv: ["ai", "messages", "--stream=false", "hi"], out: "Hello\n", err: "generation gen-7" },
  ])("$name", async ({ argv, out, err }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.out).toBe(out);
    expect(ran.err).toContain(err);
  });

  test.each([
    { name: "chat", argv: ["ai", "chat", "--stream=false", "--model", "acme/big", "--system", "be brief", "hi"], body: { model: "acme/big", messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }] } },
    { name: "responses", argv: ["ai", "responses", "--stream=false", "--model", "m", "--system", "be brief", "hi"], body: { model: "m", instructions: "be brief", input: "hi" } },
    { name: "messages", argv: ["ai", "messages", "--stream=false", "--model", "m", "--max-tokens", "50", "--system", "be brief", "hi"], body: { model: "m", max_tokens: 50, system: "be brief", messages: [{ role: "user", content: "hi" }] } },
  ])("$name sends its request", async ({ argv, body }) => {
    expect((await run(argv)).last?.body).toEqual(body);
  });

  test("chat --json prints the one raw answer and does not stream", async () => {
    const ran = await run(["ai", "chat", "--json", "hi"]);
    expect(ran.json()).toEqual({ choices: [{ message: { content: "Hello" } }] });
    expect((ran.last?.body as { stream?: boolean }).stream).toBeUndefined();
  });

  test.each([
    { name: "chat", command: "chat", chunk: { choices: [{ delta: { content: "Hel" } }] } },
    { name: "responses", command: "responses", chunk: { type: "response.output_text.delta", delta: "Hel" } },
    { name: "messages", command: "messages", chunk: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } } },
  ])("$name --json --stream is one JSON line per chunk", async ({ command, chunk }) => {
    const ran = await run(["ai", command, "--json", "--stream", "hi"]);
    const lines = ran.out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual(chunk);
    expect(lines[0]).not.toContain("\n  ");
  });

  test.each([
    { name: "--in", argv: ["ai", "chat", "--stream=false", "--in", at("question.txt")], stdin: undefined, content: "from a file" },
    { name: "standard input", argv: ["ai", "chat", "--stream=false"], stdin: ["piped", "text"], content: "piped\ntext" },
    { name: "--in -", argv: ["ai", "chat", "--stream=false", "--in", "-"], stdin: ["dash"], content: "dash" },
  ])("chat reads the message from $name", async ({ argv, stdin, content }) => {
    const ran = await run(argv, stdin === undefined ? {} : { stdin: [...stdin] });
    expect((ran.last?.body as { messages: { content: string }[] }).messages[0]?.content).toBe(content);
  });

  test.each([
    { name: "words and --in", argv: ["ai", "chat", "hi", "--in", "x.txt"], err: "not both" },
    { name: "nothing to say", argv: ["ai", "chat"], err: "give the message" },
  ])("chat refuses $name", async ({ argv, err }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain(err);
  });

  test("an interrupt signal reaches the call", async () => {
    const signal = new AbortController().signal;
    const ran = await run(["ai", "chat", "--stream=false", "hi"], { signal });
    expect(ran.last?.signal).toBe(signal);
  });
});

describe("agha ai: vectors and judgement", () => {
  test.each([
    {
      name: "embed words",
      argv: ["ai", "embed", "--model", "acme/embed", "--dimensions", "3", "hello", "world"],
      route: "embeddings",
      body: { model: "acme/embed", input: ["hello world"], dimensions: 3 },
      out: ["INDEX", "DIMENSIONS", "3"],
    },
    {
      name: "embed lines from standard input",
      argv: ["ai", "embed", "--model", "acme/embed"],
      stdin: ["one", "two"],
      route: "embeddings",
      body: { model: "acme/embed", input: ["one", "two"] },
      out: ["3"],
    },
    {
      name: "rerank a JSON array",
      argv: ["ai", "rerank", "--model", "acme/rank", "--documents", at("docs.json"), "--top-n", "1", "best", "one"],
      route: "rerank",
      body: { model: "acme/rank", query: "best one", documents: ["first", "second"], top_n: 1 },
      out: ["RANK", "0.9", "second"],
    },
    {
      name: "rerank lines of text",
      argv: ["ai", "rerank", "--model", "acme/rank", "--documents", at("docs.txt"), "q"],
      route: "rerank",
      body: { model: "acme/rank", query: "q", documents: ["first", "second"] },
      out: ["0.9"],
    },
    {
      name: "decide a choice",
      argv: ["ai", "decide", "--model", "acme/big", "--question", "tone?", "--type", "choice", "--choices", "polite,rude", "--state", "thanks"],
      route: "decisions",
      body: { model: "acme/big", state: "thanks", questions: { question: { type: "choice", instructions: "tone?", criteria: { polite: null, rude: null } } } },
      out: ["choice", "polite"],
    },
    {
      name: "decide a score",
      argv: ["ai", "decide", "--model", "m", "--question", "how?", "--type", "score", "--choices", "clarity", "--state", "s"],
      route: "decisions",
      body: { model: "m", state: "s", questions: { question: { type: "score", instructions: "how?", criteria: ["clarity"] } } },
      out: ["polite"],
    },
    {
      name: "decide with the systemone dialect",
      argv: ["ai", "decide", "--model", "m", "--question", "ok?", "--state", "s", "--dialect", "systemone"],
      route: "systemone",
      body: { model: "m", state: "s", questions: { question: { type: "noul", instructions: "ok?" } } },
      out: ["polite"],
    },
    {
      name: "extract with a schema file",
      argv: ["ai", "extract", "--in", at("body.json"), "--schema", at("fields.json")],
      route: "extractions",
      body: { model: "acme/big", state: "s", fields: { age: { type: "number" }, name: { type: "text" } } },
      out: ['"name": "Ada"'],
    },
  ])("$name", async ({ argv, route, body, out, stdin }) => {
    const ran = await run(argv, stdin === undefined ? {} : { stdin: [...stdin] });
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.last?.url).toContain(`/ai/${route}`);
    expect(ran.last?.body).toEqual(body);
    for (const text of out) {
      expect(ran.out).toContain(text);
    }
  });

  test("embed --json returns the SDK answer unchanged", async () => {
    const ran = await run(["ai", "embed", "--json", "--model", "acme/embed", "hi"]);
    expect(ran.json()).toMatchObject({ model: "acme/embed", data: [{ embedding: [0.1, 0.2, 0.3] }] });
  });

  test.each([
    { name: "embed without a model", argv: ["ai", "embed", "hi"], err: "--model is required" },
    { name: "rerank without documents", argv: ["ai", "rerank", "--model", "m", "q"], err: "--documents is required" },
    { name: "decide without a question", argv: ["ai", "decide", "--model", "m"], err: "--question" },
    { name: "decide choice without choices", argv: ["ai", "decide", "--model", "m", "--question", "q", "--state", "s", "--type", "choice"], err: "--choices" },
    { name: "decide --in with flags", argv: ["ai", "decide", "--in", at("body.json"), "--question", "q"], err: "whole body" },
    { name: "decide with an unknown dialect", argv: ["ai", "decide", "--dialect", "x", "--in", at("body.json")], err: "unknown --dialect" },
  ])("usage error: $name", async ({ argv, err }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain(err);
  });
});

describe("agha ai: media", () => {
  test("image prints urls", async () => {
    const ran = await run(["ai", "image", "--model", "acme/pic", "--n", "1", "--size", "512x512", "urls"]);
    expect(ran.out).toContain("http://img/1.png");
    expect(ran.last?.body).toEqual({ model: "acme/pic", prompt: "urls", n: 1, size: "512x512" });
  });

  test.each([
    { name: "one image to a file", extra: [], out: "one.png", files: ["one.png"] },
    { name: "several images to numbered files", extra: ["--n", "2"], out: "many.png", files: ["many-1.png", "many-2.png"] },
    { name: "several images to a folder", extra: ["--n", "2"], out: "", files: ["image-1.png", "image-2.png"] },
  ])("image writes $name", async ({ extra, out, files }) => {
    const target = out === "" ? `${dir}/` : at(out);
    const ran = await run(["ai", "image", "--model", "m", ...extra, "--out", target, "a cat"]);
    expect(ran.code).toBe(EXIT.ok);
    for (const file of files) {
      expect(readFileSync(at(file)).toString()).toBe("PNGDATA");
    }
  });

  test("image --job --wait polls the job", async () => {
    const ran = await run(["ai", "image", "--model", "m", "--job", "--wait", "--interval", "0.01", "a cat"]);
    expect(ran.out).toContain("job-1  completed");
    expect(ran.err).toContain("image job job-1: completed");
  });

  test("video --wait prints progress on standard error and downloads to --out", async () => {
    const ran = await run(["ai", "video", "--model", "acme/film", "--wait", "--interval", "0.01", "--out", at("clip.mp4"), "a cat"]);
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.err).toContain("video vid-1: queued (0s)");
    expect(ran.err).toContain("video vid-1: completed");
    expect(readFileSync(at("clip.mp4")).toString()).toBe("VIDEO");
  });

  test.each([
    { name: "failed", status: "failed" },
    { name: "expired", status: "expired" },
  ])("video that ends $name exits non-zero and downloads nothing", async ({ status }) => {
    const ran = await run(["ai", "video", "--model", "m", "--wait", "--interval", "0.01", "--out", at("never.mp4"), "a cat"], { statuses: [status] });
    expect(ran.code).toBe(EXIT.failure);
    expect(ran.seen.some((s) => s.url.endsWith("/content"))).toBe(false);
  });

  test("video without --wait returns the created job; --out needs --wait", async () => {
    const created = await run(["ai", "video", "--model", "m", "--json", "a cat"]);
    expect(created.json()).toEqual({ id: "vid-1", status: "queued" });
    const refused = await run(["ai", "video", "--model", "m", "--out", at("x.mp4"), "a cat"]);
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.err).toContain("--out needs --wait");
  });

  test("video get --wait and video content", async () => {
    const got = await run(["ai", "video", "get", "vid-1", "--wait", "--interval", "0.01"]);
    expect(got.out).toContain("vid-1  completed");
    const content = await run(["ai", "video", "content", "vid-1", "--out", at("got.mp4")]);
    expect(content.out).toContain("wrote 5 B (video/mp4)");
    expect(readFileSync(at("got.mp4")).toString()).toBe("VIDEO");
  });

  test("speech writes the audio to --out; --json prints the summary", async () => {
    const ran = await run(["ai", "speech", "--model", "acme/voice", "--voice", "alloy", "--format", "mp3", "--out", at("hello.mp3"), "--json", "hello"]);
    expect(ran.json()).toEqual({ contentType: "audio/mpeg", bytes: 5, out: at("hello.mp3") });
    expect(readFileSync(at("hello.mp3")).toString()).toBe("AUDIO");
    expect(ran.last?.body).toEqual({ model: "acme/voice", input: "hello", voice: "alloy", response_format: "mp3" });
  });

  test("speech without --out is refused on a terminal", async () => {
    const ran = await run(["ai", "speech", "--model", "m", "hello"], { stdoutIsTty: true });
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain("refusing to write binary data to the terminal");
  });

  test("transcribe sends the audio as base64 JSON and prints the text", async () => {
    const ran = await run(["ai", "transcribe", "--model", "acme/ear", "--language", "en", at("talk.mp3")]);
    expect(ran.out).toBe("hello there\n");
    expect(ran.last?.url).toContain("/ai/audio/transcriptions");
    expect(ran.last?.body).toEqual({ model: "acme/ear", language: "en", input_audio: { data: Buffer.from("AUDIOBYTES").toString("base64"), format: "mp3" } });
  });

  test("transcribe needs a format when the file has no extension", async () => {
    const ran = await run(["ai", "transcribe", "--model", "m", at("talk")]);
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain("--format");
  });
});

describe("agha ai call", () => {
  test("calls an implemented kind with the body of --in", async () => {
    const ran = await run(["ai", "call", "embedding", "--in", at("body.json")]);
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.last?.url).toContain("/ai/embeddings");
    expect(ran.last?.body).toEqual({ model: "acme/big", state: "s", fields: { age: { type: "number" } } });
    expect(ran.out).toContain('"embedding"');
  });

  test("a body from standard input, streamed as JSON lines", async () => {
    const ran = await run(["ai", "call", "chat", "--stream"], { stdin: ['{"messages":[]}'] });
    expect(ran.out.trimEnd().split("\n").map((line) => JSON.parse(line))).toHaveLength(2);
  });

  test("bytes of a kind go to --out", async () => {
    const ran = await run(["ai", "call", "speech", "--in", at("body.json"), "--out", at("call.mp3")]);
    expect(ran.out).toContain("wrote 5 B (audio/mpeg)");
    expect(readFileSync(at("call.mp3")).toString()).toBe("AUDIO");
  });

  test.each([
    { name: "a kind that is not implemented", argv: ["ai", "call", "video", "--in", at("body.json")], err: "not implemented: no provider" },
    { name: "an unknown kind", argv: ["ai", "call", "bogus", "--in", at("body.json")], err: "unknown kind bogus" },
    { name: "--stream on a kind that does not stream", argv: ["ai", "call", "embedding", "--stream", "--in", at("body.json")], err: "does not stream" },
  ])("refuses $name", async ({ argv, err }) => {
    const ran = await run(argv);
    expect(ran.code).toBe(EXIT.usage);
    expect(ran.err).toContain(err);
  });
});
