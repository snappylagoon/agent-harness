import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { describeModel } from "@agent-harness/core/bindings/bedrock/Describe";
import { AiClient } from "@agent-harness/core/Client";
import { ManualClock } from "@agent-harness/core/Clock";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiProviderSchema, InMemoryCatalogue } from "@agent-harness/core/models/Catalogue";
import { ScriptedBinding } from "@agent-harness/plugin-providers/Fake";

/**
 * The ChatRequest the agent loop hands the entry (the client), with a scripted binding in place of a provider: the system block
 * as the first message, the tools, the stored transcript as chat messages, `cache_control` where the loop puts a cache point.
 * The Bedrock bytes are held by RequestBytes.test.ts; this one holds the shape before any converter.
 */
const PROVIDER = AiProviderSchema.parse({ id: "bedrock-eu", protocol: "bedrock_converse", connection: { region: "eu-west-1" } });
const BULK = "Rule of the house. ".repeat(1500);

const weather = tool({
  name: "weather",
  description: "Weather for a city.",
  input: z.object({ city: z.string() }),
  access: AiToolAccess.Read,
  run: (input) => `sunny in ${input.city}`,
});

async function requestsOf(script: ConstructorParameters<typeof ScriptedBinding>[0], generation: Record<string, unknown>, instructions: string, turns: readonly string[]): Promise<ChatRequest[]> {
  const binding = new ScriptedBinding(script, false);
  const model = describeModel(PROVIDER, "eu.anthropic.claude-sonnet-4-6")!;
  const client = new AiClient(new InMemoryCatalogue({ providers: [PROVIDER], providerModels: [model] }), () => binding, { clock: new ManualClock() });
  const agent = new AiAgent("golden", { client, model: "bedrock-eu:eu.anthropic.claude-sonnet-4-6", tools: [weather], settings: { generation } as never });
  let previous: Awaited<ReturnType<typeof agent.request>> | null = null;
  for (const turn of turns) {
    previous = await agent.request(turn, { instructions, ...(previous === null ? {} : { previous }) });
    expect(previous.status).toBe("completed");
  }
  return binding.requests;
}

describe("the ChatRequest the loop hands the entry", () => {
  test("system first, the tools, the transcript in order", async () => {
    const [first, second] = await requestsOf(["hi there", "fine"], {}, "be brief", ["hello", "and again"]);
    // the client turns the address into the provider's own model id
    expect(first!.model).toBe("eu.anthropic.claude-sonnet-4-6");
    expect(first!.messages[0]).toEqual({ role: "system", content: "be brief" });
    expect(first!.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(first!.tools!.map((t) => (t as { function: { name: string } }).function.name)).toEqual(["weather"]);
    expect(second!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(JSON.stringify(second!.messages.slice(0, 2))).toBe(JSON.stringify(first!.messages));
  });

  test("a tool loop replays the call and its result", async () => {
    const [, second] = await requestsOf([{ text: "checking", tools: [{ id: "toolu_01", name: "weather", input: { city: "Porto" } }] }, "sunny"], {}, "be brief", ["weather in Porto?"]);
    expect(second!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    const assistant = second!.messages[2] as { tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[] };
    expect(assistant.tool_calls).toEqual([{ id: "toolu_01", type: "function", function: { name: "weather", arguments: "{\"city\":\"Porto\"}" } }]);
    expect((second!.messages[3] as { tool_call_id: string }).tool_call_id).toBe("toolu_01");
  });

  test("cache points: where cache_control sits", async () => {
    const [request] = await requestsOf(["ok"], { cachePrefixPoints: true, cacheTtl: "1h" }, BULK, ["hello"]);
    const marks = (value: unknown): number => (JSON.stringify(value).match(/"cache_control"/g) ?? []).length;
    expect(marks(request!.messages[0])).toBe(1);
    // the one tool is far below the model's cache minimum: the list gets no point (as in the Bedrock bytes)
    expect(marks(request!.tools)).toBe(0);
    expect(marks(request!.messages.at(-1))).toBe(1);
    expect(JSON.stringify(request!.messages[0])).toContain("\"ttl\":\"1h\"");
  });
});
