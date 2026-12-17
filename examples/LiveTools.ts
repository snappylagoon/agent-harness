import { z } from "zod";

import { AiAgent, aiAgentResponseOutputText, AiToolAccess, BuiltinTool, builtinTools, tool } from "@agent-harness/agent";

// bun examples/LiveTools.ts [model]
const model = process.argv[2] ?? "ollama:qwen3.5:9b";
const writes: string[] = [];
const approvals: string[] = [];

const weather = tool({
  name: "get_weather",
  description: "Current temperature in celsius for a city.",
  input: z.object({ city: z.string() }),
  access: AiToolAccess.Read,
  run: ({ city }) => ({ city, celsius: city.toLowerCase() === "lisbon" ? 21 : 12 }),
});
const flaky = tool({
  name: "get_stock",
  description: "Stock price for a ticker. Only ACME is known.",
  input: z.object({ ticker: z.string() }),
  access: AiToolAccess.Read,
  run: ({ ticker }) => {
    if (ticker.toUpperCase() !== "ACME") throw new Error(`unknown ticker ${ticker}`);
    return { ticker: "ACME", price: 42.5 };
  },
});
const saveNote = tool({
  name: "save_note",
  description: "Save a note. Needs a person's approval.",
  input: z.object({ text: z.string() }),
  access: AiToolAccess.Write,
  run: ({ text }) => {
    writes.push(text);
    return { saved: true };
  },
});

async function scenario(title: string, prompt: string, approve: boolean | null): Promise<void> {
  console.log(`\n=== ${title}`);
  const agent = new AiAgent("tester", {
    model,
    instructions: "Use the tools to answer. Be brief. If a tool fails or is denied, say so plainly.",
    tools: { local: [weather, flaky, saveNote], files: builtinTools(new URL("./fixtures", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), { tools: [BuiltinTool.FileRead] }) },
    approver: approve === null ? null : async (ask) => {
      approvals.push(JSON.stringify(ask).slice(0, 120));
      return approve;
    },
    settings: { generation: { text: { maxOutputTokens: 500 } } },
  });
  const calls: string[] = [];
  const response = await agent.request(prompt, { caller: { id: "tester@example.com", name: "Tester", kind: "user" } }).onEvent((event) => {
    if (event.kind === "tool.started" || event.kind === "tool.result") {
      const e = event as unknown as Record<string, unknown>;
      const c = e["call"] as { name?: string; state?: string } | undefined; calls.push(`${event.kind}:${c?.name ?? ""}:${c?.state ?? ""}`);
    }
  });
  console.log("tool events:", calls);
  console.log("status:", response.status, "| answer:", aiAgentResponseOutputText(response).replace(/\s+/g, " ").slice(0, 300));
}

await scenario("parallel tools", "What is the weather in Lisbon and in Oslo? Use the tool for both.", true);
await scenario("tool error", "Use get_stock to get the price of ZZZZ and tell me what happened.", true);
await scenario("builtin file_read", "Read notes.txt and tell me the owner.", true);
await scenario("write approved", "Save a note saying 'ship it'.", true);
await scenario("write denied", "Save a note saying 'drop table'.", false);
console.log("\nnotes actually written:", writes, "\napproval asks seen:", approvals.length);
