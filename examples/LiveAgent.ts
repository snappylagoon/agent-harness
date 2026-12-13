import { z } from "zod";

import { AiAgent, aiAgentResponseOutputText, AiToolAccess, tool } from "@agent-harness/agent";

// Usage:  bun examples/LiveAgent.ts [model]
//   Ollama : bun examples/LiveAgent.ts ollama:qwen3.5:9b
//   Bedrock: AWS_PROFILE=apex-dev AWS_REGION=eu-west-1 bun examples/LiveAgent.ts bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0
const model = process.argv[2] ?? "ollama:qwen3.5:9b";

const add = tool({
  name: "add",
  description: "Add two numbers and return the sum.",
  input: z.object({ a: z.number(), b: z.number() }),
  access: AiToolAccess.Read,
  run: ({ a, b }) => ({ sum: a + b }),
});

const agent = new AiAgent("calculator", {
  model,
  instructions: "You are a calculator. Always use the add tool for addition, then state the result.",
  tools: [add],
  settings: { generation: { text: { maxOutputTokens: 400 } } },
});

const response = await agent
  .request("What is 1234 + 8766?")
  .onEvent((event) => {
    const detail = event.kind.startsWith("tool") ? JSON.stringify(event).slice(0, 200) : "";
    console.log(`#${event.seq} ${event.kind} ${detail}`);
  });

console.log("\nstatus:", response.status);
console.log("answer:", aiAgentResponseOutputText(response));
