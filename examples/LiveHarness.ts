import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent, AiHarnessRegistry, aiAgentResponseOutputText, BuiltinTool, builtinTools } from "@agent-harness/agent";
import { registerHarnesses } from "@agent-harness/harnesses";

// bun examples/LiveHarness.ts <harness> <model>
//   bun examples/LiveHarness.ts agent-harness bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0
//   AWS_PROFILE=root-dev AWS_REGION=eu-west-1 bun examples/LiveHarness.ts claude_code bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0
//   bun examples/LiveHarness.ts pi ollama:qwen3.5:9b
const [name = "agent-harness", model = "ollama:qwen3.5:9b"] = process.argv.slice(2);

const work = mkdtempSync(join(tmpdir(), "harness-live-"));
writeFileSync(join(work, "notes.txt"), "project: atlas\nowner: platform-team\nversion: 7\n");

const registry = registerHarnesses(AiHarnessRegistry.default());
console.log(`registry: ${registry.names().join(", ")} | running: ${name} on ${model} in ${work}`);
// MODE=builtin: the CLI uses its own read-only tools; MODE=ours (default): it is served our tools over MCP.
const mode = process.env["MODE"] ?? "ours";
const cliTools = name === "pi" ? ["read", "grep", "find", "ls"] : ["Read", "Grep", "Glob", "LS"];
const harness = registry.build(name, { cwd: work, model, ...(mode === "builtin" ? { options: { tools: cliTools } } : {}) });

const agent = new AiAgent("worker", {
  model,
  harness,
    ...(harness === null || mode === "ours" ? { tools: builtinTools(work, { tools: [BuiltinTool.Bash, BuiltinTool.ReadFile, BuiltinTool.WriteFile, BuiltinTool.ListFiles] }) } : {}),
  approver: async (ask) => {
    console.log(`  approval asked: ${JSON.stringify(ask).slice(0, 140)}`);
    return true;
  },
  settings: { budget: { maxSeconds: 120 } },
});

const started = Date.now();
const response = await agent
  .request("Read the file notes.txt in the working directory and tell me the value of `owner`. Answer in one short sentence.", {
    caller: { id: "tester@example.com", name: "Tester", kind: "user" },
  })
  .onEvent((event) => {
    if (/^(tool\.|turn\.|model\.requested|harness)/.test(event.kind)) console.log(`  #${event.seq} ${event.kind}`);
    if (process.env["DETAIL"] && /^tool\.(calls_requested|result)/.test(event.kind)) {
      console.log(`    ${JSON.stringify(event).slice(0, 1200)}`);
    }
  });

console.log(`status: ${response.status} (${Date.now() - started} ms)`);
console.log(`answer: ${aiAgentResponseOutputText(response).replace(/\s+/g, " ").slice(0, 300)}`);
if (response.status !== "completed") console.log(JSON.stringify({ error: response.error, reason: response.reason }, null, 1).slice(0, 800));
