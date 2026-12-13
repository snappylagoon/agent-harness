// A stand-in for the `claude` CLI that speaks MCP to the tool endpoint it is given (`--mcp-config <file>`, which the harness writes):
// it lists the tools and calls the ones named in its first argument, the path of a JSON file listing `{ tool, input }` (a command
// line cannot carry JSON on every platform), then answers with one JSON document: the tools listed (name and, when it has them, the
// modes of its `mode` argument) and each call's text and error flag. MCP is JSON-RPC over POST, so this needs no SDK.
// Offline; the harness runs it as `command` instead of the real executable. It prints what a recorded `claude` turn printed.
import { readFileSync } from "node:fs";

await Bun.stdin.text();

const calls = JSON.parse(readFileSync(process.argv[2] ?? "calls.json", "utf8")) as { tool: string; input: Record<string, unknown> }[];
const config = process.argv[process.argv.indexOf("--mcp-config") + 1] as string;
const servers = (JSON.parse(readFileSync(config, "utf8")) as { mcpServers: Record<string, { url: string; headers: Record<string, string> }> }).mcpServers;
const [name, server] = Object.entries(servers)[0] as [string, { url: string; headers: Record<string, string> }];

let next = 0;
async function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  next += 1;
  const response = await fetch(server.url, {
    method: "POST",
    headers: { ...server.headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: next, method, params }),
  });
  const body = (await response.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  if (body.result === undefined) {
    throw new Error(`${method}: ${body.error?.message ?? response.status}`);
  }
  return body.result;
}

await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "stub-cli", version: "0.0.1" } });

const modesOf = (schema: unknown): string[] | null => {
  const mode = ((schema as { properties?: Record<string, unknown> }).properties ?? {})["mode"];
  if (mode === undefined) {
    return null;
  }
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (typeof node === "object" && node !== null) {
      const record = node as Record<string, unknown>;
      if (Array.isArray(record["enum"])) {
        found.push(...(record["enum"] as string[]));
      }
      Object.values(record).forEach(walk);
    }
  };
  walk(mode);
  return found;
};

const tools = ((await rpc("tools/list", {})).tools as { name: string; inputSchema: unknown }[]).map((tool) => ({ name: tool.name, modes: modesOf(tool.inputSchema) }));
const results: { tool: string; error: boolean; text: string }[] = [];
for (const call of calls) {
  const answer = (await rpc("tools/call", { name: call.tool, arguments: call.input })) as { isError?: boolean; content: { type: string; text?: string }[] };
  results.push({ tool: call.tool, error: answer.isError === true, text: answer.content.map((block) => block.text ?? "").join("\n") });
}

const text = JSON.stringify({ server: name, tools, results });
const lines: Record<string, unknown>[] = [
  { type: "system", subtype: "init", session_id: "stub-session", model: "stub", claude_code_version: "2.1.0", permissionMode: "default" },
  { type: "assistant", message: { id: "m1", model: "stub", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "result", subtype: "success", is_error: false, result: text, num_turns: 1, total_cost_usd: 0, session_id: "stub-session" },
];
for (const line of lines) {
  console.log(JSON.stringify(line));
}
export {};
