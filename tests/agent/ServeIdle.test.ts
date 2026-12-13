import { expect, test } from "bun:test";

import { startServing } from "@agent-harness/agent/tools/Serve";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 5): Bun cuts a request that sends no byte for 10 s by default ("Bun.serve() timed out a
// request after 10 seconds"). A search tool that waits on an embedding model for longer must not be cut.

test("a tool call slower than Bun's default idle timeout of 10 seconds is answered, not cut", async () => {
  const served = await startServing({
    name: "atlas",
    tools: [{ name: "slow", description: "waits", inputSchema: { type: "object", properties: {} } }],
    call: async () => {
      await new Promise((resolve) => setTimeout(resolve, 11_000));
      return { kind: "completed", output: "slept" } as never;
    },
  });
  try {
    const { url, headers } = served.endpoint.config.mcpServers["atlas"] as { url: string; headers: Record<string, string> };
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow", arguments: {} } }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("slept");
  } finally {
    await served.stop();
  }
}, 40_000);
