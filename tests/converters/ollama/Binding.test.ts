import { describe, expect, test } from "bun:test";

import { OllamaBinding } from "@agent-harness/core/bindings/ollama/Binding";
import type { FetchFunction } from "@agent-harness/core/bindings/ollama/Binding";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import { assemble } from "@agent-harness/core/generation/Streaming";
import type { AiDelta } from "@agent-harness/core/generation/Streaming";

import { chatGenerate, chatStream, embeddingContext, textContext } from "../../core/BindingsSupport";

const PROTOCOL = "ollama";

// The binding is transport and the converter: a stand-in `fetch` records what was sent and answers with captured frames.

const final = { done: true, done_reason: "stop", prompt_eval_count: 12, eval_count: 3 };
const ndjson = (...frames: unknown[]): string => frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n";

function server(answer: (path: string, body: Record<string, unknown>) => { status?: number; text: string }): { fetch: FetchFunction; sent: { path: string; body: Record<string, unknown> }[] } {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const fetch: FetchFunction = async (input, init) => {
    const path = new URL(input).pathname;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ path, body });
    const { status, text } = answer(path, body);
    return new Response(text, { status: status ?? 200 });
  };
  return { fetch, sent };
}

const binding = (fetch: FetchFunction, attempts = 1): OllamaBinding => new OllamaBinding({ fetch, attempts, contextTokens: 4096 });
const context = textContext({ modelId: "qwen3:8b", settings: { reasoning: "off" } });

async function collect(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const events: unknown[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

describe("the Ollama binding over the converter", () => {
  test("a text call sends the converter's body and reads the answer back", async () => {
    const { fetch, sent } = server(() => ({ text: JSON.stringify({ ...final, message: { role: "assistant", content: "Hi!" } }) }));
    const generation = (await chatGenerate(binding(fetch), context, PROTOCOL)) as AiTurn;
    expect(sent[0]).toMatchObject({ path: "/api/chat", body: { model: "qwen3:8b", stream: false, think: false, options: { num_ctx: 4096, num_predict: 4096 } } });
    expect(generation.message.content).toEqual([{ kind: "text", text: "Hi!" }]);
    expect(generation.usage).toMatchObject({ inputTokens: 12, outputTokens: 3 });
  });

  test("a stream is deltas that assemble to the answer", async () => {
    const frames = ndjson(
      { message: { role: "assistant", content: "", thinking: "hm" } },
      { message: { role: "assistant", content: "Hi" } },
      { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "weather", arguments: { city: "Porto" } } }] } },
      { ...final, message: { role: "assistant", content: "" } },
    );
    const { fetch, sent } = server(() => ({ text: frames }));
    const events = await collect(chatStream(binding(fetch), context, PROTOCOL));
    expect(sent[0]?.body["stream"]).toBe(true);
    const deltas = events.filter((event): event is AiDelta => !isAiCallError(event) && "kind" in (event as object));
    const generation = assemble(deltas) as AiTurn;
    expect(generation.message.content.map((part) => part.kind)).toEqual(["reasoning", "text", "tool_use"]);
    expect(generation.stopReason).toBe("tool_use");
    expect(generation.usage).toMatchObject({ inputTokens: 12, outputTokens: 3 });
  });

  test("an error frame in the middle of a stream ends it with that error", async () => {
    const { fetch } = server(() => ({ text: ndjson({ message: { role: "assistant", content: "Hi" } }, { error: "runner died" }) }));
    const events = await collect(chatStream(binding(fetch), context, PROTOCOL));
    const last = events[events.length - 1];
    expect(isAiCallError(last) && last.message).toContain("runner died");
  });

  test.each([
    [404, { error: "model 'qwen3:8b' not found" }, "model_not_pulled"],
    [400, { error: "the context length of 4096 was exceeded" }, "context_overflow"],
    [429, { error: "slow down" }, "http_429"],
  ])("status %p is the error %p", async (status, body, code) => {
    const { fetch } = server(() => ({ status, text: JSON.stringify(body) }));
    const generation = await chatGenerate(binding(fetch), context, PROTOCOL);
    expect(isAiCallError(generation) && generation.code).toBe(code);
  });

  test("an answer with no token counts is an error, not a guess", async () => {
    const { fetch } = server(() => ({ text: JSON.stringify({ done: true, message: { role: "assistant", content: "x" } }) }));
    const generation = await chatGenerate(binding(fetch), context, PROTOCOL);
    expect(isAiCallError(generation) && generation.code).toBe("missing_usage");
  });

  test("a call the converter refuses never reaches the network", async () => {
    const { fetch, sent } = server(() => ({ text: "{}" }));
    const forced = textContext({ modelId: "qwen3:8b", tools: [{ name: "w", description: "d", inputSchema: { type: "object" } }], settings: { toolChoice: { any: true, name: null } } });
    const generation = await chatGenerate(binding(fetch), forced, PROTOCOL);
    expect(isAiCallError(generation) && generation.code).toBe("unsupported_setting");
    expect(sent).toEqual([]);
  });

  test("embeddings are one request with truncation off and one vector back per input", async () => {
    const { fetch, sent } = server(() => ({ text: JSON.stringify({ embeddings: [[1, 2], [3, 4]], prompt_eval_count: 5 }) }));
    const generation = (await binding(fetch).embed(embeddingContext("nomic-embed-text", ["a", "b"]))) as AiTurn;
    expect(sent[0]).toMatchObject({ path: "/api/embed", body: { input: ["a", "b"], truncate: false, options: { num_ctx: 4096 } } });
    expect(generation.message.content.map((part) => (part as unknown as { vector: number[] }).vector)).toEqual([[1, 2], [3, 4]]);
  });

  test("what discovery learned of a model decides what is sent: a model that cannot think is not asked to be off", async () => {
    const show = { capabilities: ["completion", "tools"], model_info: { "llama.context_length": 8192 } };
    const { fetch, sent } = server((path) => (path === "/api/tags" ? { text: JSON.stringify({ models: [{ name: "qwen3:8b" }] }) } : path === "/api/show" ? { text: JSON.stringify(show) } : { text: JSON.stringify({ ...final, message: { role: "assistant", content: "ok" } }) }));
    const ollama = binding(fetch);
    await ollama.discover(AiProviderSchema.parse({ id: "ollama", protocol: "ollama", modelSource: "discovered" }));
    await chatGenerate(ollama, context, PROTOCOL);
    expect(sent[sent.length - 1]?.body).not.toHaveProperty("think");
  });
});
