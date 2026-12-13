import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HEADER_DROPPED_FIELDS, HEADER_GENERATION_ID, V1Path } from "@agent-harness/api/v1/Paths";
import { SSE_DONE, SSE_KEEP_ALIVE } from "@agent-harness/api/v1/Sse";
import { capabilities } from "@agent-harness/core";
import { decisionsRequest, noulQuestion } from "@agent-harness/core/decisions/index";
import { ModelApi } from "@agent-harness/host/ModelApi";
import type { ModelOffering } from "@agent-harness/host/methods/Models";
import {
  zChatResult,
  zChatStreamChunk,
  zCreateEmbeddingsResponse,
  zCreateRerankResponse,
  zDecisionsResponse,
  zExtractionsResponse,
  zGenerationContentResponse,
  zGenerationResponse,
  zGetModelsResponse,
  zListEndpointsResponse2,
  zMessagesResult,
  zModelsList,
  zResponsesResult,
} from "@agent-harness/openrouter";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The model API over a real server and a host whose model is the scripted fake (no network, no paid service): every route answers a body
// the generated schema of the spec accepts, carries X-Generation-Id, and the generation read back agrees with the usage of the call.
// Decisions and rerank have no fake binding, so the host client answers them from a stub; the route, the seam and the record are real.

const MODEL = "fake:scripted";
const EMBED = "fake:embed";
const USAGE = { input: 11, output: 5 };
const CARD = "fake/scripted";

const offeringOf = (card: string, outputs: string[]) => ({ ...offering, address: `fake:${card}`, labModel: { ...offering.labModel, id: `fake/${card}` }, capabilities: { ...offering.capabilities, output: { modalities: new Set(outputs), maxTokens: 500 } } }) as unknown as ModelOffering;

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
/** The catalogue of the stubbed seam: one offering per output modality the model list is filtered by. */
const OFFERINGS = [offering, offeringOf("decider", ["decisions"]), offeringOf("reranker", ["rerank"]), offeringOf("embedder", ["embeddings"])];

/** The host client's decide and rerank are answered by stubs, and the seam gets a catalogue with one card (the inline fake has none). */
function stubKinds(running: Running): void {
  const client = running.host.client as unknown as Record<string, unknown>;
  client["decide"] = async (request: { model: string }) => ({ model: request.model, usage: { input_tokens: 7, output_tokens: 3 }, answers: { q: { type: "noul", noul: 0.9 } } });
  client["extract"] = async (request: { model: string }) => ({ model: request.model, usage: { input_tokens: 9, output_tokens: 4 }, answers: { name: { type: "text", value: "Ann" } } });
  client["rerank"] = async (request: { model: string }) => ({ model: request.model, results: [{ index: 0, relevance_score: 0.9, document: { text: "a" } }], usage: { total_tokens: 6 } });
  (running.host as unknown as { modelApi: ModelApi }).modelApi = new ModelApi({ client: running.host.client as never, offerings: async () => OFFERINGS });
}

async function start(server: Parameters<typeof startServer>[1] = {}): Promise<Running> {
  const running = await startServer({}, server, { replies: [{ text: "hello from the fake", usage: USAGE }], embedModel: "embed" });
  stubKinds(running);
  return running;
}

let running: Running;
beforeAll(async () => {
  running = await start();
});
afterAll(cleanup);

type Counts = { prompt: number; completion: number };
type Row = {
  name: string;
  verb: string;
  path: string;
  body?: unknown;
  schema: { safeParse(value: unknown): { success: boolean } };
  /** The tokens of the call as its own body reports them; absent: the route is a read. */
  counts?: (body: any) => Counts;
};

const chatBody = { model: MODEL, messages: [{ role: "user", content: "hi" }] };
const decide = decisionsRequest({ model: MODEL, state: "s", questions: { q: noulQuestion("yes?") } });
const inOut = (b: any): Counts => ({ prompt: b.usage.input_tokens, completion: b.usage.output_tokens });

const rows: Row[] = [
  { name: "chat JSON", verb: "POST", path: V1Path.ChatCompletions, body: chatBody, schema: zChatResult, counts: (b) => ({ prompt: b.usage.prompt_tokens, completion: b.usage.completion_tokens }) },
  { name: "responses", verb: "POST", path: V1Path.Responses, body: { model: MODEL, input: "hi" }, schema: zResponsesResult, counts: inOut },
  { name: "messages", verb: "POST", path: V1Path.Messages, body: { model: MODEL, max_tokens: 50, messages: [{ role: "user", content: "hi" }] }, schema: zMessagesResult, counts: inOut },
  { name: "embeddings", verb: "POST", path: V1Path.Embeddings, body: { model: EMBED, input: ["alpha beta"] }, schema: zCreateEmbeddingsResponse, counts: (b) => ({ prompt: b.usage.prompt_tokens, completion: 0 }) },
  { name: "rerank", verb: "POST", path: V1Path.Rerank, body: { model: MODEL, query: "q", documents: ["a"] }, schema: zCreateRerankResponse, counts: (b) => ({ prompt: b.usage.total_tokens, completion: 0 }) },
  { name: "extractions", verb: "POST", path: V1Path.Extractions, body: { model: MODEL, state: "Ann signed.", fields: { name: { type: "text" } } }, schema: zExtractionsResponse, counts: inOut },
  { name: "systemone", verb: "POST", path: V1Path.Systemone, body: decide, schema: zDecisionsResponse, counts: inOut },
  { name: "decisions", verb: "POST", path: V1Path.Decisions, body: decide, schema: zDecisionsResponse, counts: inOut },
  { name: "models", verb: "GET", path: V1Path.Models, schema: zGetModelsResponse },
  { name: "embeddings models", verb: "GET", path: V1Path.EmbeddingsModels, schema: zModelsList },
  { name: "rerank models", verb: "GET", path: V1Path.RerankModels, schema: zModelsList },
  { name: "endpoints", verb: "GET", path: `${V1Path.Models}/${CARD}/endpoints`, schema: zListEndpointsResponse2 },
];

describe("every route answers the spec's body, with a generation id", () => {
  test.each(rows)("$name", async (row) => {
    const { response, status, json } = await call(running, row.verb, row.path, row.body === undefined ? {} : { body: row.body });
    expect(status).toBe(200);
    expect(row.schema.safeParse(json).success).toBe(true);
    const generationId = response.headers.get(HEADER_GENERATION_ID);
    expect(generationId).toMatch(/^gen-/);
    if (row.counts === undefined) {
      return;
    }
    // the record the call left agrees with the usage the body reported
    const read = await call(running, "GET", `${V1Path.Generation}?id=${generationId}`);
    expect(read.status).toBe(200);
    expect(zGenerationResponse.safeParse(read.json).success).toBe(true);
    const counts = row.counts(json);
    expect(read.json.data.tokens_prompt).toBe(counts.prompt);
    expect(read.json.data.tokens_completion).toBe(counts.completion);
  });

  test("generation content of a chat call, and the id of the answer is the id of its body", async () => {
    const made = await call(running, "POST", V1Path.ChatCompletions, { body: chatBody });
    const id = made.response.headers.get(HEADER_GENERATION_ID);
    expect(id).toBe(made.json.id);
    const { response, status, json } = await call(running, "GET", `${V1Path.GenerationContent}?id=${id}`);
    expect(status).toBe(200);
    expect(zGenerationContentResponse.safeParse(json).success).toBe(true);
    expect(json.data.output.completion).toBe("hello from the fake");
    expect(response.headers.get(HEADER_GENERATION_ID)).toBe(id);
  });

  // output_modalities narrows the catalogue: the list holds the cards of the offerings that produce a listed modality
  const modalities: [string, string, string[]][] = [
    ["text", "text", [CARD]],
    ["decisions", "decisions", ["fake/decider"]],
    ["rerank", "rerank", ["fake/reranker"]],
    ["embeddings", "embeddings", ["fake/embedder"]],
    ["two at once", "text,rerank", [CARD, "fake/reranker"]],
  ];
  test.each(modalities)("models with output_modalities %s", async (_name, query, cards) => {
    const { status, json } = await call(running, "GET", `${V1Path.Models}?output_modalities=${query}`);
    expect(status).toBe(200);
    expect(json.data.map((model: { id: string }) => model.id).sort()).toEqual([...cards].sort());
  });

  test("the listing of a kind is the listing with that output modality", async () => {
    const { json } = await call(running, "GET", V1Path.RerankModels);
    expect(json.data.map((model: { id: string }) => model.id)).toEqual(["fake/reranker"]);
  });

  test("capabilities is the kinds table, and a reserved kind says why it is not served", async () => {
    const { response, status, json } = await call(running, "GET", V1Path.Capabilities);
    expect(status).toBe(200);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    expect(json).toEqual(JSON.parse(JSON.stringify(capabilities())));
    const reserved = json.kinds.filter((kind: { implemented: boolean }) => !kind.implemented);
    expect(reserved.length).toBeGreaterThan(0);
    expect(reserved.every((kind: { blocker: string | null }) => typeof kind.blocker === "string")).toBe(true);
  });

  test("a hint of a converted call is reported as dropped, not failed", async () => {
    const { status, response } = await call(running, "POST", V1Path.Responses, { body: { model: MODEL, input: "hi", prompt_cache_key: "k" } });
    expect(status).toBe(200);
    expect(response.headers.get(HEADER_DROPPED_FIELDS) ?? "").toContain("prompt_cache_key");
  });
});

/** The data frames and the comment lines of an SSE body. */
const framesOf = (text: string): { data: string[]; comments: string[] } => {
  const parts = text.split("\n\n").filter((part) => part !== "");
  return {
    data: parts.filter((part) => part.startsWith("data: ")).map((part) => part.slice("data: ".length)),
    comments: parts.filter((part) => part.startsWith(":")),
  };
};

const stream = async (target: Running): Promise<Response> =>
  await fetch(`${target.url}${V1Path.ChatCompletions}`, {
    method: "POST",
    headers: { Authorization: "Bearer agha_ann_secret", "Content-Type": "application/json" },
    body: JSON.stringify({ ...chatBody, stream: true }),
  });

describe("chat as a stream", () => {
  test("every chunk validates, the usage chunk is last before [DONE], and the record agrees with it", async () => {
    const response = await stream(running);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text.endsWith(SSE_DONE)).toBe(true);
    const frames = framesOf(text).data;
    expect(frames.at(-1)).toBe("[DONE]");
    const chunks = frames.slice(0, -1).map((frame) => JSON.parse(frame));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(zChatStreamChunk.safeParse(chunk).success).toBe(true);
    }
    const usage = chunks.at(-1);
    expect(usage.choices).toEqual([]);
    const id = response.headers.get(HEADER_GENERATION_ID);
    expect(chunks.every((chunk) => chunk.id === id)).toBe(true);
    const read = await call(running, "GET", `${V1Path.Generation}?id=${id}`);
    expect(read.json.data.tokens_prompt).toBe(usage.usage.prompt_tokens);
    expect(read.json.data.tokens_completion).toBe(usage.usage.completion_tokens);
    expect(read.json.data.streamed).toBe(true);
  });
});

describe("a slow model", () => {
  let slow: Running;
  beforeAll(async () => {
    slow = await start({ v1: { keepAliveMs: 25 } });
    const client = slow.host.client as unknown as { generate: (...args: unknown[]) => any };
    const real = client.generate.bind(client);
    // the model is silent between two events: the stream says so with comment lines
    client.generate = (...args: unknown[]) => {
      const inner = real(...args);
      return {
        then: inner.then.bind(inner),
        cancel: inner.cancel.bind(inner),
        async *[Symbol.asyncIterator]() {
          let first = true;
          for await (const event of inner) {
            if (!first) {
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            first = false;
            yield event;
          }
        },
      };
    };
  });

  test("keep-alive comments come between the data frames", async () => {
    const text = await (await stream(slow)).text();
    expect(text).toContain(SSE_KEEP_ALIVE);
    expect(framesOf(text).data.at(-1)).toBe("[DONE]");
  });
});
