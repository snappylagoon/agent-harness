import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServing } from "@agent-harness/agent/tools/Serve";
import { CodexBinding, codexConfig } from "@agent-harness/harnesses/bindings/Codex";
import { startModelGateway } from "@agent-harness/harnesses/model-gateway/index";
import type { GatewayRequestLog } from "@agent-harness/harnesses/model-gateway/index";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 7): the real codex never called one of our MCP tools. Two causes, both ours: the gateway dropped
// the `namespace` tools Codex offers an MCP server's tools in, and `codex exec` refuses an MCP call that is not pre-approved. This runs the
// real codex (skipped when it is not installed) against our gateway and our MCP endpoint, on a scripted model that calls the tool.

const usage = { kind: "usage", usage: { inputTokens: 11, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] } };
const script = [
  { events: [{ kind: "tool_use_start", index: 0, toolUseId: "c1", name: "mcp__atlas__session_search" }, { kind: "tool_use_input", index: 0, partialJson: '{"query":"rollout"}' }, { kind: "content_stop", index: 0 }, { kind: "message_stop", stopReason: "tool_use" }, usage] },
  { events: [{ kind: "text", index: 0, text: "done" }, { kind: "content_stop", index: 0 }, { kind: "message_stop", stopReason: "end_turn" }, usage] },
] as never;

test.skipIf(Bun.which("codex") === null)("the real codex is offered our MCP tool by the gateway, calls it, and the call reaches our endpoint", async () => {
  const calls: { tool: string; args: unknown }[] = [];
  const served = await startServing({
    name: "atlas",
    tools: [{ name: "session_search", description: "search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }],
    call: async (tool, args) => {
      calls.push({ tool, args });
      return { kind: "completed", output: "found it" } as never;
    },
  });
  const offered: GatewayRequestLog[] = [];
  const gateway = await startModelGateway(new GatewayModel(script), "test:m", { log: (request) => offered.push(request) });
  const home = mkdtempSync(join(tmpdir(), "atlas-codex-test-"));
  try {
    writeFileSync(join(home, "config.toml"), codexConfig(gateway.url));
    const { url, headers } = served.endpoint.config.mcpServers["atlas"] as { url: string; headers: Record<string, string> };
    const token = (headers["Authorization"] as string).replace("Bearer ", "");
    const binding = new CodexBinding();
    const channel = binding.hostArgv({ config: "", allowed: ["mcp__atlas__session_search"], approvalTool: null, directory: home, url, token, tools: [] } as never);
    const process = Bun.spawn(
      ["codex", "exec", "--json", "--skip-git-repo-check", "--ephemeral", "--color", "never", "--sandbox", "read-only", "-c", "approval_policy=never", "-c", "web_search=disabled", "-c", "model=test:m", ...channel, "-"],
      { env: { ...globalThis.process.env, CODEX_HOME: home, ATLAS_GATEWAY_TOKEN: gateway.token, ATLAS_MCP_TOKEN: token }, stdin: new Blob(["search"]), stdout: "pipe", stderr: "pipe" },
    );
    const timer = setTimeout(() => process.kill(), 60_000);
    const out = await new Response(process.stdout).text();
    await process.exited;
    clearTimeout(timer);
    expect(offered[0]?.toolNames).toContain("mcp__atlas__session_search");
    expect(calls).toEqual([{ tool: "session_search", args: { query: "rollout" } }]);
    expect(out).toContain("done");
  } finally {
    await gateway.stop();
    await served.stop();
    rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
