import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launchable } from "@agent-harness/agent/harness/cli/WindowsShim";
import { stopProcess } from "@agent-harness/agent/harness/cli/Process";
import { startServing } from "@agent-harness/agent/tools/Serve";
import { AcpConnection, acpDuplexFromNodeStreams } from "../../packages/acp/src";
import { CodexBinding, codexConfig } from "@agent-harness/harnesses/codex/Binding";
import { CODEX_CLIENT, CodexMethod, CodexNotification } from "@agent-harness/harnesses/codex/Protocol";
import { startModelGateway } from "@agent-harness/harnesses/model-gateway/index";
import type { GatewayRequestLog } from "@agent-harness/harnesses/model-gateway/index";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 7): the real codex never called one of our MCP tools. Two causes, both ours: the gateway dropped
// the `namespace` tools Codex offers an MCP server's tools in, and an MCP call that is not pre-approved is refused. This runs the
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
    // the app-server, as CodexAppServerHarness starts it: JSON-RPC on stdio, no jsonrpc member
    const { command, args } = launchable(Bun.which("codex") as string, ["app-server", "-c", "web_search=disabled", "-c", "model=test:m", ...channel]);
    const child = spawn(command, [...args], {
      env: { ...globalThis.process.env, CODEX_HOME: home, ATLAS_GATEWAY_TOKEN: gateway.token, ATLAS_MCP_TOKEN: token },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    const connection = new AcpConnection(acpDuplexFromNodeStreams(child.stdout, child.stdin), { omitJsonRpcHeader: true });
    let said = "";
    const finished = new Promise<void>((resolve) => {
      connection.onNotification(CodexNotification.ItemCompleted, (params) => {
        const item = (params as { item?: { type?: string; text?: string } }).item;
        if (item?.type === "agentMessage") said += item.text ?? "";
      });
      connection.onNotification(CodexNotification.TurnCompleted, () => resolve());
    });
    try {
      await connection.request(CodexMethod.Initialize, { clientInfo: CODEX_CLIENT });
      connection.notify(CodexMethod.Initialized, {});
      const started = (await connection.request(CodexMethod.ThreadStart, { cwd: home, approvalPolicy: "never", sandbox: "read-only" })) as { thread: { id: string } };
      await connection.request(CodexMethod.TurnStart, { threadId: started.thread.id, input: [{ type: "text", text: "search" }] });
      await finished;
    } finally {
      clearTimeout(timer);
      connection.close();
      // the whole tree, so nothing holds the home open
      await stopProcess(child, () => child.exitCode !== null);
    }
    const out = said;
    expect(offered[0]?.toolNames).toContain("mcp__atlas__session_search");
    expect(calls).toEqual([{ tool: "session_search", args: { query: "rollout" } }]);
    expect(out).toContain("done");
  } finally {
    await gateway.stop();
    await served.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}, 90_000);
