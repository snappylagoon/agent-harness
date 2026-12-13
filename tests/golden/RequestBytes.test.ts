import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { BedrockConverseBinding } from "@agent-harness/core/bindings/bedrock/Binding";
import type { IBedrockRuntime } from "@agent-harness/core/bindings/bedrock/Binding";
import { describeModel } from "@agent-harness/core/bindings/bedrock/Describe";
import { AiClient } from "@agent-harness/core/Client";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiProviderSchema, InMemoryCatalogue } from "@agent-harness/core/models/Catalogue";

/**
 * The bytes of the ConverseStream request of the MAIN chat call, through the real agent loop (system, tools, messages, cache
 * points, reasoning replay) with a fake Bedrock runtime. A prompt-cache prefix breaks on one moved byte, so the chat boundary
 * (ChatRequest/ChatResult and the Bedrock converter) must send what the path before the boundary sent.
 *
 * How the files in fixtures/request-bytes-loop/ were captured: this same file was run, with UPDATE_GOLDEN=1, in a worktree at
 * the integration branch before step s7 (feature/unified-api-operations, 74d86a6a), where the binding still built the request
 * from the older context type. The files were committed as they were; the test never overwrites an existing one. Set UPDATE_GOLDEN=1 only to
 * write a file that is missing.
 */
const DIR = join(import.meta.dir, "fixtures", "request-bytes-loop");
const PROVIDER = AiProviderSchema.parse({ id: "bedrock-eu", protocol: "bedrock_converse", connection: { region: "eu-west-1" } });
const MODEL = "bedrock-eu:eu.anthropic.claude-sonnet-4-6";
const USAGE = { inputTokens: 10, outputTokens: 4 };

type Frame = Record<string, unknown>;

const bytesAsBase64 = (_key: string, value: unknown): unknown => (value instanceof Uint8Array ? { $bytes: Buffer.from(value).toString("base64") } : value);

const textAnswer = (text: string): Frame[] => [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } },
  { contentBlockStop: { contentBlockIndex: 0 } },
  { messageStop: { stopReason: "end_turn" } },
  { metadata: { usage: USAGE } },
];

/** A signed thought, a sentence and a call of the `weather` tool: the model's turn that the next request must replay as it came. */
const toolAnswer: Frame[] = [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: "let me check" } } } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: "sig-1" } } } },
  { contentBlockStop: { contentBlockIndex: 0 } },
  { contentBlockDelta: { contentBlockIndex: 1, delta: { text: "checking" } } },
  { contentBlockStop: { contentBlockIndex: 1 } },
  { contentBlockStart: { contentBlockIndex: 2, start: { toolUse: { toolUseId: "toolu_01", name: "weather" } } } },
  { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: "{\"city\":\"Porto\"}" } } } },
  { contentBlockStop: { contentBlockIndex: 2 } },
  { messageStop: { stopReason: "tool_use" } },
  { metadata: { usage: USAGE } },
];

const weather = tool({
  name: "weather",
  description: "Weather for a city.",
  input: z.object({ city: z.string() }),
  access: AiToolAccess.Read,
  run: (input) => `sunny in ${input.city}`,
});

type Scenario = { readonly answers: Frame[][]; readonly tools: boolean; readonly generation: Record<string, unknown>; readonly turns: readonly string[]; readonly bulk?: true };

// A prefix certainly below the model's cache minimum gets no cache point, so the cache scenarios carry a long system text.
const BULK = "Rule of the house. ".repeat(1500);

const SCENARIOS: Readonly<Record<string, Scenario>> = {
  "plain-text": { answers: [textAnswer("hi there"), textAnswer("fine")], tools: false, generation: {}, turns: ["hello", "and again"] },
  "tool-loop-reasoning-replay": { answers: [toolAnswer, textAnswer("sunny")], tools: true, generation: { text: { reasoning: "high" } }, turns: ["weather in Porto?"] },
  "cache-points-5m": { answers: [textAnswer("ok")], tools: true, generation: { cachePrefixPoints: true, cacheTtl: "5m" }, turns: ["hello"], bulk: true },
  "cache-points-1h": { answers: [textAnswer("ok")], tools: true, generation: { cachePrefixPoints: true, cacheTtl: "1h" }, turns: ["hello"], bulk: true },
  "forced-tool": { answers: [textAnswer("ok")], tools: true, generation: { text: { toolChoice: { any: false, name: "weather" } } }, turns: ["hello"] },
};

/** Every ConverseStream request body the scenario sent, in order, as the SDK command held it. */
async function sentBy(scenario: Scenario): Promise<string> {
  const sent: unknown[] = [];
  let next = 0;
  const runtime: IBedrockRuntime = {
    async send(command: unknown) {
      sent.push((command as { input: unknown }).input);
      const frames = scenario.answers[Math.min(next, scenario.answers.length - 1)]!;
      next += 1;
      return { stream: (async function* () { yield* frames; })() };
    },
  };
  const binding = new BedrockConverseBinding("eu-west-1", { client: runtime, clock: new ManualClock(), attempts: 1 });
  const model = describeModel(PROVIDER, "eu.anthropic.claude-sonnet-4-6")!;
  const client = new AiClient(new InMemoryCatalogue({ providers: [PROVIDER], providerModels: [model] }), () => binding, { clock: new ManualClock() });
  const agent = new AiAgent("golden", {
    client,
    model: MODEL,
    ...(scenario.tools ? { tools: [weather] } : {}),
    settings: { generation: scenario.generation } as never,
  });
  let previous: Awaited<ReturnType<typeof agent.request>> | null = null;
  for (const turn of scenario.turns) {
    previous = await agent.request(turn, { instructions: scenario.bulk === true ? BULK : "be brief", ...(previous === null ? {} : { previous }) });
    expect(previous.status).toBe("completed");
  }
  return JSON.stringify(sent, bytesAsBase64, 2) + "\n";
}

describe("the main chat request of an existing session, byte for byte", () => {
  test.each(Object.keys(SCENARIOS))("%s", async (name) => {
    const path = join(DIR, `${name}.json`);
    const bytes = await sentBy(SCENARIOS[name]!);
    if (!existsSync(path) && process.env["UPDATE_GOLDEN"] === "1") {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(path, bytes);
    }
    expect(bytes).toBe(readFileSync(path, "utf8"));
  });
});
