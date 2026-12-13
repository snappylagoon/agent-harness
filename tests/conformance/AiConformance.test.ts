import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HEADER_GENERATION_ID, V1Path } from "@agent-harness/api/v1/Paths";
import { AiErrorCode, KINDS, RESERVED_KINDS, capabilities } from "@agent-harness/core";
import { ModelApi } from "@agent-harness/host/ModelApi";
import type { ModelOffering } from "@agent-harness/host/methods/Models";
import { zApiError, zChatStreamChunk } from "@agent-harness/openrouter";
import { AI_PREFIX } from "@agent-harness/protocol";

import { AI_CASES, CARD, CHAT_BODY, EMBED, MODEL, generationSchema } from "./AiCases";
import { cleanup, onlyToken, startWorld, tokenOf } from "./World";
import type { World } from "./World";

// The model API family against the real server of the world, over plain fetch (no SDK): every implemented route answers the body of the
// generated schema with X-Generation-Id; a bad request answers the OpenRouter error envelope; a reserved kind answers 501; the capabilities
// are the kinds table; a token holding one ai:<category> scope reaches that category only.

let world: World;
beforeAll(async () => {
  world = await startWorld({ embedModel: "embed" });
  // the host client's decide, extract and rerank have no fake binding: stubs answer them, the route and the record are real
  const client = world.running.host.client as unknown as Record<string, unknown>;
  client["decide"] = async (request: { model: string }) => ({ model: request.model, usage: { input_tokens: 7, output_tokens: 3 }, answers: { q: { type: "noul", noul: 0.9 } } });
  client["extract"] = async (request: { model: string }) => ({ model: request.model, usage: { input_tokens: 9, output_tokens: 4 }, answers: { name: { type: "text", value: "Ann" } } });
  client["rerank"] = async (request: { model: string }) => ({ model: request.model, results: [{ index: 0, relevance_score: 0.9, document: { text: "a" } }], usage: { total_tokens: 6 } });
  const offering = {
    address: MODEL,
    key: null,
    providerId: "fake",
    modelId: "scripted",
    name: "scripted",
    lab: null,
    labModel: { id: CARD, name: "scripted", description: "a model", expiresOn: null, knowledgeCutoff: null, tokenizer: null, instructType: null, isModerated: false },
    capabilities: { input: { modalities: new Set(["text"]), maxTokens: 1000, parameters: new Set(["temperature", "max_tokens"]) }, output: { modalities: new Set(["text"]), maxTokens: 500 } },
    pricing: { prompt: "0.000001", completion: "0.000002" },
    discount: null,
    enabled: true,
    deprecated: false,
  } as unknown as ModelOffering;
  (world.running.host as unknown as { modelApi: ModelApi }).modelApi = new ModelApi({ client: world.running.host.client as never, offerings: async () => [offering] });
}, 60_000);
afterAll(cleanup);

async function ask(verb: string, path: string, options: { token?: string; body?: unknown } = {}) {
  const response = await fetch(`${world.url}${path}`, {
    method: verb,
    headers: { Authorization: `Bearer ${options.token ?? tokenOf("ann")}`, ...(options.body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return { response, status: response.status, json: (await response.clone().json().catch(() => null)) as any };
}

describe("every implemented route answers the schema of the spec", () => {
  test.each(AI_CASES.map((row) => [row.name, row] as const))("%s", async (_name, row) => {
    const { response, status, json } = await ask(row.verb, row.path, { body: row.body });
    expect(status).toBe(200);
    expect(row.schema.safeParse(json).success).toBe(true);
    const id = response.headers.get(HEADER_GENERATION_ID);
    expect(id).toMatch(/^gen-/);
    if (row.records === true) {
      const read = await ask("GET", `${V1Path.Generation}?id=${id}`);
      expect(read.status).toBe(200);
      expect(generationSchema.safeParse(read.json).success).toBe(true);
    }
  });

  test("chat as a stream: every chunk validates and the last frame is [DONE]", async () => {
    const response = await fetch(`${world.url}${V1Path.ChatCompletions}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenOf("ann")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...CHAT_BODY, stream: true }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    const frames = (await response.text()).split("\n\n").filter((part) => part.startsWith("data: ")).map((part) => part.slice("data: ".length));
    expect(frames.at(-1)).toBe("[DONE]");
    const chunks = frames.slice(0, -1).map((frame) => JSON.parse(frame));
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => zChatStreamChunk.safeParse(chunk).success)).toBe(true);
  });
});

describe("the refusals", () => {
  test("a bad request is the OpenRouter error envelope, with a generation id", async () => {
    const { response, status, json } = await ask("POST", V1Path.ChatCompletions, { body: {} });
    expect(status).toBe(400);
    expect(zApiError.safeParse(json).success).toBe(true);
    expect(json.error.code).toBe(400);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
  });

  test.each(RESERVED_KINDS.map((row) => [row.id, `${AI_PREFIX}/${row.paths[0]}`] as const))("the reserved kind %s answers 501 kind_not_implemented", async (_id, path) => {
    const { status, json } = await ask("POST", path, { body: {} });
    expect(status).toBe(501);
    expect(json.error.metadata.reason).toBe(AiErrorCode.KindNotImplemented);
  });

  // ai:retrieval holds the embeddings and refuses chat
  test.each([
    ["embeddings", V1Path.Embeddings, { model: EMBED, input: ["a"] }, 200],
    ["chat", V1Path.ChatCompletions, CHAT_BODY, 403],
  ] as const)("a token holding only ai:retrieval on %s is %d", async (_name, path, body, expected) => {
    const { status } = await ask("POST", path, { token: onlyToken("ai:retrieval"), body });
    expect(status).toBe(expected);
  });
});

describe("capabilities", () => {
  test("lists every kind of the table with its implemented flag and blocker", async () => {
    const { status, json } = await ask("GET", V1Path.Capabilities);
    expect(status).toBe(200);
    expect(json.kinds.map((kind: { id: string }) => kind.id)).toEqual(KINDS.map((row) => row.id));
    expect(json).toEqual(JSON.parse(JSON.stringify(capabilities())));
    for (const row of KINDS) {
      const listed = json.kinds.find((kind: { id: string }) => kind.id === row.id);
      expect([listed.implemented, listed.blocker]).toEqual([row.implemented, row.blocker]);
    }
  });
});
