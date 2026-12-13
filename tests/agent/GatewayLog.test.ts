import { expect, test } from "bun:test";

import { startModelGateway } from "@agent-harness/harnesses/model-gateway/index";
import type { GatewayRequestLog } from "@agent-harness/harnesses/model-gateway/index";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 4): whether our tools were offered to Codex's model "could not be told from here (the
// gateway does not log the tools it receives)". The gateway now reports each request at debug level, with the names of the tools offered.

const ok = [{ events: [{ kind: "text", index: 0, text: "ok" }, { kind: "content_stop", index: 0 }, { kind: "message_stop", stopReason: "end_turn" }, { kind: "usage", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] } }] }] as never;

test("the gateway reports the tools each request offered, never the prompt or the token", async () => {
  const seen: GatewayRequestLog[] = [];
  const gateway = await startModelGateway(new GatewayModel(ok), "test:default", { log: (request) => seen.push(request) });
  try {
    const response = await fetch(`${gateway.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-x",
        messages: [{ role: "user", content: "a secret prompt" }],
        tools: [
          { type: "function", function: { name: "mcp__atlas__session_search", description: "search", parameters: { type: "object", properties: {} } } },
          { type: "function", function: { name: "list_mcp_resources", description: "list", parameters: { type: "object", properties: {} } } },
        ],
      }),
    });
    expect(response.status).toBe(200);
  } finally {
    await gateway.stop();
  }
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ codec: "openai-chat", model: "gpt-x", address: "test:default", toolCount: 2 });
  expect(seen[0]?.toolNames).toEqual(["mcp__atlas__session_search", "list_mcp_resources"]);
  expect(JSON.stringify(seen)).not.toContain("a secret prompt");
  expect(JSON.stringify(seen)).not.toContain(gateway.token);
});
