import { z } from "zod";

import { AiAgent, aiAgentResponseOutputText, AiToolAccess, tool } from "@agent-harness/agent";
import {
  type IAiGenerator,
  AiStopReason,
  AiTurnSchema,
  AiUsageSchema,
  type AiTurn,
  AiResolvedTextSettingsSchema,
  AiRole,
  textInTextOut,
} from "@agent-harness/core";

// The smallest CLI on top of the packages: a scripted model (no network, no key), one tool, the answer on stdout.
//
//   bun examples/minimal-cli.ts ["a city"]        prints:  The weather in <city> is <n> degrees.
//
// Replace `ScriptedModel` with a real model by dropping `client` and giving `model: "ollama:qwen3.5:9b"` (or a Bedrock address).
const city = process.argv[2] ?? "Lisbon";

const usage = AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1 });
type ChatRequest = Parameters<IAiGenerator["generate"]>[0];
const say = (content: unknown[], stopReason: AiStopReason): AiTurn =>
  AiTurnSchema.parse({ message: { id: null, role: AiRole.ASSISTANT, content }, stopReason, usage });

/** A model that plays a fixed script: first it asks for the tool, then it answers from the tool's result. */
class ScriptedModel implements IAiGenerator {
  private calls = 0;

  async capabilities() {
    return textInTextOut({ contextTokens: 200_000, outputTokens: 8_000, cachePoints: true });
  }

  async textSettings(address: string, values: Readonly<Record<string, unknown>> = {}) {
    return AiResolvedTextSettingsSchema.parse({ modelId: address, maxOutputTokens: 4096, ...values });
  }

  async generate(request: ChatRequest): Promise<AiTurn> {
    this.calls += 1;
    if (this.calls === 1) {
      return say([{ kind: "tool_use", toolUseId: "tu-1", name: "get_weather", input: { city } }], AiStopReason.ToolUse);
    }
    const seen = JSON.stringify(request.messages);
    const degrees = /celsius\W+(\d+)/.exec(seen)?.[1] ?? "?";
    return say([{ kind: "text", text: `The weather in ${city} is ${degrees} degrees.` }], AiStopReason.EndTurn);
  }

  async *stream(request: ChatRequest) {
    yield await this.generate(request);
  }
}

const weather = tool({
  name: "get_weather",
  description: "Current temperature in celsius for a city.",
  input: z.object({ city: z.string() }),
  access: AiToolAccess.Read,
  run: ({ city: name }) => ({ city: name, celsius: name.toLowerCase() === "lisbon" ? 21 : 12 }),
});

const agent = new AiAgent("minimal", {
  model: "test:scripted",
  client: new ScriptedModel(),
  instructions: "Use the tool, then answer in one sentence.",
  tools: [weather],
});

const response = await agent.request(`What is the weather in ${city}?`);
console.log(aiAgentResponseOutputText(response));
process.exit(response.status === "completed" ? 0 : 1);
