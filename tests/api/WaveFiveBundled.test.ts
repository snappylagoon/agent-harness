import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";

import { AiToolAccess, AiToolErrorKind, BuiltinTool } from "@agent-harness/agent";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { AiErrorCode, PluginDataApi } from "@agent-harness/core";
import { GrantStatus, PluginCapability, PluginKind, PluginTrust, bootHarness, pluginKind } from "@agent-harness/kernel";
import type { GrantState, IBootConfig, IKernel } from "@agent-harness/kernel";
import { DataService, dataOf } from "@agent-harness/plugin-data";
import * as data from "@agent-harness/plugin-data/Data";
import { storageOf } from "@agent-harness/plugin-storage/Storage";
import { ToolCallFailed, tool } from "@agent-harness/plugin-tools";
import * as agentTalk from "@agent-harness/plugin-tools/AgentTalk";
import * as assignments from "@agent-harness/plugin-tools/Assignments";
import * as builtin from "@agent-harness/plugin-tools/Builtin";
import * as delegateTalk from "@agent-harness/plugin-tools/DelegateTalk";
import * as delegates from "@agent-harness/plugin-tools/Delegates";
import * as files from "@agent-harness/plugin-tools/Files";
import * as issues from "@agent-harness/plugin-tools/Issues";
import * as local from "@agent-harness/plugin-tools/Local";
import * as memory from "@agent-harness/plugin-tools/Memory";
import * as runtime from "@agent-harness/plugin-tools/Runtime";
import * as timers from "@agent-harness/plugin-tools/Timers";
import * as worktrees from "@agent-harness/plugin-tools/Worktrees";

// Keep public subpaths and the host's real module map across the archive cutover.
// Runtime is a helper library; Local is the mountable runtime-tools entry.
const DATA = "@agent-harness/plugin-data/Data";
const STORAGE = "@agent-harness/plugin-storage/Storage";
const LOCAL = "@agent-harness/plugin-tools/Local";
const EMBEDDING = "@agent-harness/plugin-seams/Embedding";
const CONTRIBUTE = PluginCapability.ContributeTools;
const ENTRIES = [
  [DATA, "data", data, []],
  ["@agent-harness/plugin-tools/AgentTalk", "agent-talk", agentTalk, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Assignments", "tools-assignments", assignments, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Builtin", "tools-builtin", builtin, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/DelegateTalk", "delegate-talk", delegateTalk, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Delegates", "tools-delegates", delegates, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Files", "tools-files", files, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Issues", "tools-issues", issues, [CONTRIBUTE]],
  [LOCAL, "tools-runtime", local, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Memory", "tools-memory", memory, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Timers", "tools-timers", timers, [CONTRIBUTE]],
  ["@agent-harness/plugin-tools/Worktrees", "tools-worktrees", worktrees, [CONTRIBUTE]],
] as const;

const kernels: IKernel[] = [];
async function boot(plugins: IBootConfig["plugins"], extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}): Promise<IKernel> {
  // Cordis config is data-only. Supply executable tool declarations through apply.
  const modules = { ...BUNDLED_MODULES };
  const rows = plugins.map(row => {
    if (row.module !== LOCAL) return row;
    const options = row.options as local.IRuntimeToolsOptions;
    modules[LOCAL] = { default: {
      ...local.default,
      apply: (ctx: Parameters<typeof local.default.apply>[0]) => local.default.apply(ctx, options),
    } };
    return { id: row.id, module: LOCAL };
  });
  const kernel = await bootHarness({ plugins: rows, modules, ...extra });
  kernels.push(kernel);
  return kernel;
}

function pluginOf(kernel: IKernel, id: string) {
  const plugin = kernel.snapshot().plugins.find((row) => row.id === id);
  if (plugin === undefined) throw new Error(`the ${id} plugin did not mount`);
  return plugin;
}

const declaration = () => tool({
  name: "wave_five_echo",
  description: "Echo an ephemeral offline input",
  input: z.object({ text: z.string() }),
  access: AiToolAccess.Read,
  run: ({ text }, context) => `${context.conversationId ?? "no-chat"}:${text}`,
});
const localRow = () => ({ id: "local", module: LOCAL, options: { prefix: "wave5_", declarations: [declaration()] } });
const ECHO = "wave5_wave_five_echo";
const call = () => ({ signal: AbortSignal.timeout(5_000), extras: { conversationId: "wave5-chat" } });
const storageRow = () => ({ id: "storage", module: STORAGE, options: { url: "libsql::memory:" } });
const dataRow = () => ({ id: "data", module: DATA, options: { gcIntervalSeconds: 0 } });
const scope = { kind: "user", id: "wave5-user" } as const;
const manifest = () => ({
  name: "note",
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object", required: ["title"], properties: { title: { type: "string" } }, additionalProperties: false },
  api: PluginDataApi.ReadWrite,
});

afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.dispose();
});

describe("the bundled Wave Five public entries", () => {
  test.each(ENTRIES)("%s preserves its identity, name and capabilities", (module, name, entry, capabilities) => {
    const bundled = BUNDLED_MODULES[module] as { default?: { name?: string; capabilities?: readonly string[] } };
    expect(bundled.default).toBe(entry.default);
    expect(bundled.default?.name).toBe(name);
    expect(bundled.default?.capabilities).toEqual(capabilities);
  });

  test("Runtime exposes the real helpers without inventing a mountable default", () => {
    const bundled = BUNDLED_MODULES["@agent-harness/plugin-tools/Runtime"] as typeof runtime;
    expect(bundled.registerRuntime).toBe(runtime.registerRuntime);
    expect(bundled.runtimeToolEntry).toBe(runtime.runtimeToolEntry);
    expect(bundled.ToolCallFailed).toBe(ToolCallFailed);
    expect("default" in bundled).toBe(false);
  });
});

describe("real tool registrations", () => {
  test("Local preserves metadata, call context and owner across unmount/remount", async () => {
    const row = localRow();
    const kernel = await boot([row]);
    const plugin = pluginOf(kernel, "local");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    const registry = kernel.root.tools;
    const entry = registry.require(ECHO);
    expect(registry.list().map(({ id, owner }) => ({ id, owner }))).toEqual([{ id: ECHO, owner: "local" }]);
    expect(entry.access).toBe("read");
    expect(entry.description).toBe("Echo an ephemeral offline input");
    expect(entry.inputSchema).toMatchObject({ type: "object", required: ["text"] });
    expect(await entry.handler({ text: "offline" }, call())).toBe("wave5-chat:offline");
    await kernel.unmount("local");
    expect(registry.ids()).toEqual([]);
    await kernel.mount({ id: row.id, module: LOCAL });
    expect(registry.require(ECHO)).not.toBe(entry);
    expect(await registry.require(ECHO).handler({ text: "remounted" }, call())).toBe("wave5-chat:remounted");
    await kernel.dispose();
    await kernel.dispose();
    expect(registry.ids()).toEqual([]);
    expect(kernel.root.get("tools")).toBeUndefined();
  });

  test("Local translates real runtime input refusal without executing a declaration", async () => {
    let invoked = 0;
    const kernel = await boot([{ id: "local", module: LOCAL, options: {
      declarations: [tool({ name: "validate", input: z.object({ value: z.number() }), run: () => { invoked++; return "called"; } })],
    } }]);
    await expect(Promise.resolve(kernel.root.tools.require("validate").handler({ value: "wrong" }, call())))
      .rejects.toMatchObject({ name: "ToolCallFailed", error: { kind: AiToolErrorKind.Input, code: "invalid_input" } });
    expect(invoked).toBe(0);
  });

  // Mount real adapters, but never invoke delegation, shell, network or host data.
  test.each([
    ["Builtin", { tools: [BuiltinTool.FileRead], root: import.meta.dir }],
    ["Files", {}], ["Issues", {}], ["Timers", {}],
    ["Worktrees", { projectsBase: import.meta.dir }],
    ["AgentTalk", {}], ["DelegateTalk", {}], ["Memory", {}],
  ] as const)("%s contributes owned tools and removes them on unmount", async (entry, options) => {
    const kernel = await boot([
      { id: "embedding", module: EMBEDDING },
      { id: "adapter", module: `@agent-harness/plugin-tools/${entry}`, options: { ...options, prefix: "wave5_" } },
    ]);
    expect(pluginOf(kernel, "adapter").status).toBe("active");
    const registry = kernel.root.tools;
    const rows = registry.list();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.owner).toBe("adapter");
      expect(row.id.startsWith("wave5_")).toBe(true);
      expect(typeof row.entry.handler).toBe("function");
    }
    await kernel.unmount("adapter");
    expect(registry.ids()).toEqual([]);
  });

  test.each(["Assignments", "Delegates"])("%s mounts an explicitly empty assignment list offline", async (entry) => {
    const kernel = await boot([{ id: "assignments", module: `@agent-harness/plugin-tools/${entry}`, options: { assignments: [] } }]);
    expect(pluginOf(kernel, "assignments").status).toBe("active");
    expect(kernel.root.tools.ids()).toEqual([]);
  });
});

describe("real runtime contribution grants", () => {
  test.each(["missing", GrantStatus.Denied, GrantStatus.Revoked, GrantStatus.Expired, GrantStatus.Granted] as const)(
    "%s grant controls registration for a user-trust entry",
    async (status) => {
      const denied: string[] = [];
      const kernel = await boot([localRow()], {
        grants: {
          trust: () => PluginTrust.User,
          get: (_id, bundleHash, capability): GrantState | null => {
            if (capability !== CONTRIBUTE || status === "missing") return null;
            return status === GrantStatus.Granted
              ? { status, bundleHash, grantedBy: "wave5-host", grantedAt: 1, expiresAt: null, requestId: "wave5" }
              : { status, bundleHash, at: 1 };
          },
        },
        onCapabilityDenied: (id, capability) => denied.push(`${id}:${capability}`),
      });
      expect(pluginOf(kernel, "local").trust).toBe(PluginTrust.User);
      if (status === GrantStatus.Granted) {
        expect(pluginOf(kernel, "local").status).toBe("active");
        expect(await kernel.root.tools.require(ECHO).handler({ text: "granted" }, call())).toBe("wave5-chat:granted");
        expect(denied).toEqual([]);
      } else {
        expect(pluginOf(kernel, "local").status).toBe("failed");
        expect(kernel.root.tools.ids()).toEqual([]);
        expect(denied).toEqual([`local:${CONTRIBUTE}`]);
      }
    },
  );
});

describe("Data with the real storage lifecycle", () => {
  // pending --storage mount--> active --Data unmount--> absent
  // --Data remount--> active with persisted rows --dispose--> services absent.
  test("waits for storage, persists through Data remount, and closes storage exactly once", async () => {
    const kernel = await boot([dataRow()]);
    expect(pluginOf(kernel, "data").status).toBe("pending");
    expect(kernel.root.get("data")).toBeUndefined();
    await kernel.mount(storageRow());
    expect(pluginOf(kernel, "data").status).toBe("active");
    expect(kernel.snapshot().services.data).toBe("data");
    const service = dataOf(kernel.root);
    expect(service).toBeInstanceOf(DataService);
    const notes = await service.collection("wave5", manifest());
    await notes.create({ title: "persisted" }, { scope, id: "one" });
    await kernel.unmount("data");
    expect(kernel.root.get("data")).toBeUndefined();
    await kernel.mount(dataRow());
    const restored = dataOf(kernel.root);
    expect(restored).not.toBe(service);
    expect(restored.collections()).toEqual([]);
    const reopened = await restored.collection("wave5", manifest());
    expect((await reopened.get("one", [scope]))?.data).toEqual({ title: "persisted" });
    const storage = storageOf(kernel.root);
    const close = spyOn(storage.storage, "close");
    try {
      await kernel.dispose();
      await kernel.dispose();
      expect(close).toHaveBeenCalledTimes(1);
      await expect(close.mock.results[0]!.value).resolves.toBeUndefined();
      expect(kernel.root.get("data")).toBeUndefined();
      expect(kernel.root.get("storage")).toBeUndefined();
    } finally {
      close.mockRestore();
    }
  });

  test("empty Data capabilities need no grant and collection disable/redeclare/purge reaches storage", async () => {
    const denied: string[] = [];
    const kernel = await boot([storageRow(), dataRow()], {
      grants: { get: () => null, trust: () => PluginTrust.User },
      onCapabilityDenied: (id, capability) => denied.push(`${id}:${capability}`),
    });
    expect(pluginOf(kernel, "data").status).toBe("active");
    expect(pluginOf(kernel, "data").capabilities).toEqual([]);
    expect(pluginOf(kernel, "data").trust).toBe(PluginTrust.User);
    const service = dataOf(kernel.root);
    const notes = await service.collection("wave5", manifest());
    await notes.create({ title: "ephemeral" }, { scope, id: "one" });
    // API exposure remains closed without the host's allow list.
    expect(service.apiLevel("wave5", "note")).toBe(PluginDataApi.None);
    await service.disable("wave5", "note");
    expect(service.find("wave5", "note")).toBeUndefined();
    const restored = await service.collection("wave5", manifest());
    expect((await restored.get("one", [scope]))?.data).toEqual({ title: "ephemeral" });
    expect(await service.purge("wave5", "note")).toBe(1);
    expect(service.collections()).toEqual([]);
    const empty = await service.collection("wave5", manifest());
    expect(await empty.get("one", [scope])).toBeNull();
    expect(denied).toEqual([]);
    expect(kernel.root.tools.ids()).toEqual([]);
  });

  test("a real Data consent refusal leaves no live or persisted declaration", async () => {
    const requests: unknown[] = [];
    const kernel = await boot([storageRow(), { ...dataRow(), options: {
      gcIntervalSeconds: 0,
      consent: async (request: unknown) => { requests.push(request); return null; },
    } }]);
    const service = dataOf(kernel.root);
    await expect(service.collection("wave5", manifest())).rejects.toMatchObject({ code: AiErrorCode.ApprovalDenied });
    expect(requests).toEqual([{ plugin: "wave5", action: "create_collection", collection: "note" }]);
    expect(service.collections()).toEqual([]);
    const unit = await storageOf(kernel.root).readOnlyUnit("wave5-consent");
    try {
      expect(await unit.pluginData.getCollection("default", "wave5", "note")).toBeNull();
    } finally {
      await unit[Symbol.asyncDispose]();
    }
  });
});
