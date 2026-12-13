import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

import { mcpMemory } from "@agent-harness/agent";
import type { IAiMcpTransport } from "@agent-harness/agent";

/** A real MCP server (the SDK's), in this process: `echo` (read-only), `delete_all` (no hints) and `add` (two numbers). */
export function fixtureServer(): McpServer {
  const server = new McpServer({ name: "fixture", version: "1.0.0" });
  server.registerTool("echo", { description: "Echo the text back", inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }));
  server.registerTool("delete_all", { description: "Delete everything" }, () => ({ content: [{ type: "text", text: "deleted" }] }));
  server.registerTool("add", { description: "Add two numbers", inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } }, ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] }));
  return server;
}

/** The transports a `McpServers` is given in tests: one fixture server per id; an id in `down` cannot be reached. */
export function transports(down: readonly string[] = []): (spec: { readonly id: string }, headers: Readonly<Record<string, string>>, env: Readonly<Record<string, string>>) => IAiMcpTransport {
  return (spec) => {
    if (down.includes(spec.id)) {
      return {
        open: () => Promise.reject(new Error("connection refused")),
      };
    }
    return mcpMemory(fixtureServer());
  };
}

/** A real MCP server over streamable HTTP on a free port of this machine; `seen` holds the Authorization header of each request. */
export function httpFixture(): { readonly url: string; readonly seen: string[]; stop(): void } {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      seen.push(request.headers.get("authorization") ?? "");
      const mcp = fixtureServer();
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      return await transport.handleRequest(request);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, seen, stop: () => void server.stop(true) };
}
