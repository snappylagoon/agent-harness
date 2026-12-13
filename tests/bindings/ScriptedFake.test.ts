import { describe, expect, test } from "bun:test";

import { ChatFinishReason } from "@agent-harness/core/converters/Converter";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { ChunkDeltas } from "@agent-harness/core/converters/Boundary";
import { fromChatResult } from "@agent-harness/core/converters/Chat";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { FakeBinding, ScriptedBinding, messageIdsOf } from "@agent-harness/plugin-providers/Fake";
import { scriptedChatChunks, scriptedChatResult } from "@agent-harness/plugin-providers/ScriptedChat";
import { routeFor } from "../core/BindingsSupport";

const request = (text: string): ChatRequest => ({ model: "m", messages: [{ role: "user", content: text }] }) as ChatRequest;
const route = routeFor({ settings: { modelId: "m" } }, "fake");

describe("a scripted chat result", () => {
  test.each([
    ["text", { text: "hi" }, ChatFinishReason.Stop],
    ["a tool call", { tools: [{ id: "c1", name: "weather", input: { city: "Rome" } }] }, ChatFinishReason.ToolCalls],
  ])("%s maps to a turn with its finish reason", (_name, answer, finish) => {
    const result = scriptedChatResult(answer);
    expect(result.choices[0]?.finish_reason).toBe(finish);
    const turn = fromChatResult(result);
    expect(isAiCallError(turn)).toBe(false);
  });

  test("its chunks carry the usage on the finish chunk", () => {
    const items = scriptedChatChunks({ text: "hi", usage: { input: 4, output: 5 } });
    const deltas = new ChunkDeltas();
    const out = items.flatMap((item) => {
      const got = "chunk" in item ? deltas.chunk(item.chunk) : [];
      return isAiCallError(got) ? [] : got;
    });
    expect(Array.isArray(out)).toBe(true);
    expect(items.at(-1)).toMatchObject({ chunk: { usage: { prompt_tokens: 4, completion_tokens: 5 } } });
  });
});

describe("the scripted binding", () => {
  test("it records the exact request and cycles its replies", async () => {
    const binding = new ScriptedBinding(["one", "two"]);
    const sent = request("hello");
    await binding.generate(sent, route);
    const second = await binding.generate(request("again"), route);
    const third = await binding.generate(request("again"), route);
    expect(binding.requests[0]).toBe(sent);
    expect(second.choices[0]?.message.content).toBe("two");
    expect(third.choices[0]?.message.content).toBe("one");
  });

  test("$MESSAGE_ID is the first id the request names", async () => {
    const binding = new ScriptedBinding(["id $MESSAGE_ID"]);
    const sent = request("[m1] user: hi\n[m2] assistant: yo");
    expect(messageIdsOf(sent)).toEqual(["m1", "m2"]);
    expect((await binding.generate(sent, route)).choices[0]?.message.content).toBe("id m1");
  });

  test("the fake routes an embedding to the narrow embedder by its model id", async () => {
    const fake = new FakeBinding(new ScriptedBinding(["x"]), 8);
    fake.narrowModelId = "narrow";
    const settings = (modelId: string) => ({ kind: "embedding", modelId }) as never;
    const inputs = [{ kind: "text" as const, text: "hello world" }];
    await fake.embed({ settings: settings("narrow"), inputs });
    await fake.embed({ settings: settings("wide"), inputs });
    expect(fake.narrow.calls).toBe(1);
    expect(fake.embedding.calls).toBe(1);
  });
});
