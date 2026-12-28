import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDecisionKind, aiToolListEverything } from "@agent-harness/agent";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { McpErrorCode, SCRIPT_TOOL_NAMES } from "@agent-harness/core";
import { GrantStatus, PluginCapability, PluginTrust, bootHarness } from "@agent-harness/kernel";
import type { GrantState, IBootConfig, IKernel } from "@agent-harness/kernel";
import * as agent from "@agent-harness/plugin-agent";
import { McpService, McpStatus, mcpServers } from "@agent-harness/plugin-mcp";
import * as servers from "@agent-harness/plugin-mcp/Servers";
import { scriptToolsPlugin } from "@agent-harness/plugin-script-tools";
import * as scripts from "@agent-harness/plugin-script-tools/Tools";

const MCP = "@agent-harness/plugin-mcp/Servers";
const SCRIPTS = "@agent-harness/plugin-script-tools/Tools";
const ENTRIES = [
  [MCP, "mcp-servers", servers, [PluginCapability.ContributeTools, PluginCapability.ContributeCommands]],
  [SCRIPTS, "script-tools", scripts, [PluginCapability.ContributeTools, PluginCapability.HooksGate, PluginCapability.TurnTools]],
] as const;

const kernels: IKernel[] = [];
const folders: string[] = [];
const call = () => ({ signal: AbortSignal.timeout(5_000), extras: { conversationId: "wave6" } });

function temporaryFolder() {
  const folder = mkdtempSync(join(tmpdir(), "wave6-bundled-"));
  folders.push(folder);
  return folder;
}

async function boot(plugins: IBootConfig["plugins"], extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}) {
  const kernel = await bootHarness({ plugins, modules: BUNDLED_MODULES, ...extra });
  kernels.push(kernel);
  return kernel;
}

function pluginOf(kernel: IKernel, id: string) {
  const plugin = kernel.snapshot().plugins.find((row) => row.id === id);
  if (plugin === undefined) throw new Error(`${id} did not mount`);
  return plugin;
}

function scriptRow() {
  const folder = temporaryFolder();
  return {
    id: "scripts",
    module: SCRIPTS,
    options: {
      userDir: join(folder, "tools"),
      trustFile: join(folder, "trust.json"),
      dataDir: join(folder, "runs"),
    },
  };
}

const mcpRow = () => ({ id: "mcp", module: MCP, options: { autoConnect: false } });

afterEach(async () => {
  try {
    for (const kernel of kernels.splice(0)) await kernel.dispose();
  } finally {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  }
});

describe("the bundled Wave Six public entries", () => {
  test.each(ENTRIES)("%s preserves module identity, name and declared capabilities", (module, name, entry, capabilities) => {
    const bundled = BUNDLED_MODULES[module] as typeof entry;
    expect(bundled).toBe(entry);
    expect(bundled.default).toBe(entry.default);
    expect(bundled.default.name).toBe(name);
    expect(bundled.default.capabilities).toEqual(capabilities);
  });

  test("package roots expose the mountable entries and Agent remains a composition library", () => {
    expect(mcpServers).toBe(servers.default);
    expect(scriptToolsPlugin).toBe(scripts.default);
    expect("default" in agent).toBe(false);
    for (const name of ["registryAgent", "RegistryToolRuntime", "registrySkills", "registryPromptSource", "provenanceSink", "compactedLoop"] as const) {
      expect(typeof agent[name]).toBe("function");
    }
    expect(BUNDLED_MODULES["@agent-harness/plugin-agent"]).toBeUndefined();
    expect(Object.keys(BUNDLED_MODULES).filter((key) => key === "@agent-harness/plugin-agent" || key.startsWith("@agent-harness/plugin-agent/"))).toEqual([]);
  });
});

describe("real contribution permissions", () => {
  for (const [module, , , capabilities] of ENTRIES) {
    for (const capability of capabilities) {
      test.each(["missing", GrantStatus.Denied, GrantStatus.Revoked, GrantStatus.Expired, GrantStatus.Granted] as const)(
        `${module} ${capability}: %s grant`,
        async (status) => {
          const denied: string[] = [];
          const row = module === MCP ? mcpRow() : scriptRow();
          const kernel = await boot([row], {
            grants: {
              trust: () => PluginTrust.User,
              get: (_id, bundleHash, requested): GrantState | null => {
                const chosen = requested === capability ? status : GrantStatus.Granted;
                if (chosen === "missing") return null;
                return chosen === GrantStatus.Granted
                  ? { status: chosen, bundleHash, grantedBy: "wave6", grantedAt: 1, expiresAt: null, requestId: "wave6" }
                  : { status: chosen, bundleHash, at: 1 };
              },
            },
            onCapabilityDenied: (id, requested) => denied.push(`${id}:${requested}`),
          });
          expect(pluginOf(kernel, row.id).trust).toBe(PluginTrust.User);
          expect(pluginOf(kernel, row.id).status).toBe(status === GrantStatus.Granted ? "active" : "failed");
          expect(denied).toEqual(status === GrantStatus.Granted ? [] : [`${row.id}:${capability}`]);
          expect(kernel.root.tools.ids().length > 0).toBe(status === GrantStatus.Granted);
          if (status !== GrantStatus.Granted) {
            expect(kernel.root.commands.ids()).toEqual([]);
            expect(kernel.root.hooks.ids()).toEqual([]);
            expect(kernel.root.turnTools.ids()).toEqual([]);
            expect(kernel.root.get(module === MCP ? "mcp" : "script-tools")).toBeUndefined();
          }
        },
      );
    }
  }
});

describe("MCP Servers offline mount and policy refusals", () => {
  test("mounts without transport, refuses policy/config changes, and removes owned registrations on unmount", async () => {
    const row = {
      ...mcpRow(),
      options: {
        autoConnect: false,
        policy: { allowedUrls: [] },
        servers: { declared: { url: "https://wave6.invalid/mcp", enabled: false } },
      },
    };
    const kernel = await boot([row]);
    expect(pluginOf(kernel, "mcp")).toMatchObject({ status: "active", trust: PluginTrust.Bundled });
    const service = kernel.root.mcp;
    expect(service).toBeInstanceOf(McpService);
    expect(service.servers.list()).toMatchObject([{ id: "declared", status: McpStatus.Disabled, tools: [] }]);
    expect(kernel.root.commands.ids().length).toBeGreaterThan(0);

    await expect(service.connect({ id: "blocked", url: "https://wave6.invalid/mcp" })).rejects.toMatchObject({ code: McpErrorCode.Refused });
    expect(service.servers.has("blocked")).toBe(false);
    await expect(service.remove("declared")).rejects.toMatchObject({ code: McpErrorCode.Refused });
    expect(service.servers.list()).toMatchObject([{ id: "declared", status: McpStatus.Disabled, tools: [] }]);

    await kernel.unmount("mcp");
    expect(kernel.root.get("mcp")).toBeUndefined();
    expect(kernel.root.tools.ids()).toEqual([]);
    expect(kernel.root.commands.ids()).toEqual([]);

    await kernel.mount(row);
    expect(kernel.root.mcp).not.toBe(service);
    expect(kernel.root.mcp.servers.list()).toMatchObject([{ id: "declared", status: McpStatus.Disabled, tools: [] }]);
    await kernel.dispose();
    await kernel.dispose();
    expect(kernel.root.get("mcp")).toBeUndefined();
  });
});

describe("Script Tools offline mount and disposal", () => {
  test("registers owned tools, hook gate and turn tools and removes every registration on unmount", async () => {
    const row = scriptRow();
    const kernel = await boot([row]);
    expect(pluginOf(kernel, "scripts")).toMatchObject({ status: "active", trust: PluginTrust.Bundled });

    const runtime = new agent.RegistryToolRuntime(kernel.root);
    const specs = await runtime.tools(aiToolListEverything());
    expect(specs.map((spec) => [spec.tool.name, spec.access, spec.approval])).toEqual([
      [SCRIPT_TOOL_NAMES.read, "read", "none"],
      [SCRIPT_TOOL_NAMES.write, "write", "call"],
      [SCRIPT_TOOL_NAMES.run, "read", "call"],
    ]);
    expect(kernel.root.tools.list().every((entry) => entry.owner === "scripts")).toBe(true);

    const gate = kernel.root.hooks.require("plugin:scripts:script_tool_gate");
    expect(gate).toMatchObject({ kind: "gate", failure: "closed" });
    expect(
      await gate.handler(
        { tool_name: SCRIPT_TOOL_NAMES.write, tool_input: { op: "create", name: "echo" } },
        {
          hookId: "wave6",
          event: gate.event,
          signal: AbortSignal.timeout(5_000),
          lookups: { getIssue: async () => null, listIssues: async () => [], getSession: async () => null, getProject: async () => null },
        },
      ),
    ).toMatchObject({ decision: HookDecisionKind.Ask });
    expect(kernel.root.turnTools.ids()).toEqual(["plugin:scripts:script_tools"]);

    await expect(Promise.resolve(kernel.root.tools.require(SCRIPT_TOOL_NAMES.run).handler({ name: "missing-tool", args: {} }, call()))).rejects.toThrow(/no tool named "missing-tool" exists/);

    await kernel.unmount("scripts");
    expect(kernel.root.get("script-tools")).toBeUndefined();
    expect(kernel.root.tools.ids()).toEqual([]);
    expect(kernel.root.hooks.ids()).toEqual([]);
    expect(kernel.root.turnTools.ids()).toEqual([]);

    await kernel.mount(row);
    expect(kernel.root.tools.ids()).toHaveLength(3);
    expect(kernel.root.hooks.ids()).toHaveLength(1);
    expect(kernel.root.turnTools.ids()).toHaveLength(1);
    await kernel.dispose();
    await kernel.dispose();
    expect(kernel.root.get("script-tools")).toBeUndefined();
  });
});
