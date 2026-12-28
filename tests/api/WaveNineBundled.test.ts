import "@agent-harness/host/PluginBindings";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE } from "@agent-harness/core";
import { Context, GrantStatus, PluginCapability, PluginTrust, Service, UI_CONTRACT, bootHarness, legacyCapability, requireCapability } from "@agent-harness/kernel";
import type { GrantState, IBootConfig, ICommandContext, IKernel, PluginCapabilityName, RegistryKey } from "@agent-harness/kernel";
import { Context as SdkContext, Service as SdkService } from "@agent-harness/plugin-sdk";
import * as ui from "@agent-harness/plugin-ui";
import * as directory from "@agent-harness/plugin-ui/Directory";
import * as plugins from "@agent-harness/plugin-ui/Plugins";
import * as tools from "@agent-harness/plugin-ui/Tools";
import * as marketplaceRoot from "@agent-harness/plugin-marketplace";
import * as bundles from "@agent-harness/plugin-marketplace/Bundles";
import * as marketplace from "@agent-harness/plugin-marketplace/Marketplace";
import * as councilRoot from "@agent-harness/plugin-council";
import * as council from "@agent-harness/plugin-council/Council";
import * as taskBoardRoot from "@agent-harness/plugin-task-board";
import * as taskBoard from "@agent-harness/plugin-task-board/TaskBoard";
import { ISSUE_GATE_ASSIGNMENT_OPTIONS_ID, ISSUE_GATE_HOOK_ID } from "@agent-harness/plugin-task-board/Gate";
import { UI_PLUGIN_TOOLS } from "@agent-harness/protocol/wire";
import { waitFor } from "../e2e/support/Process";

const ENTRIES = [
  ["@agent-harness/plugin-ui/Directory", "ui-directory", directory, [PluginCapability.ContributeUi]],
  ["@agent-harness/plugin-ui/Plugins", "ui-plugins", plugins, [PluginCapability.ContributeUi]],
  ["@agent-harness/plugin-ui/Tools", "ui-tools", tools, [PluginCapability.ContributeTools]],
  ["@agent-harness/plugin-marketplace/Bundles", "bundles-directory", bundles,
    [PluginCapability.ContributeSkills, PluginCapability.ContributePrompts, PluginCapability.ContributeAgents]],
  ["@agent-harness/plugin-marketplace/Marketplace", "marketplace", marketplace, [PluginCapability.ContributeCommands]],
  ["@agent-harness/plugin-council/Council", "council", council,
    [PluginCapability.ContributeCommands, PluginCapability.InvokeModels, PluginCapability.SpawnSubagents]],
  ["@agent-harness/plugin-task-board/TaskBoard", "task-board", taskBoard,
    [PluginCapability.ContributeTools, PluginCapability.ContributeSkills, PluginCapability.ContributeUi,
      PluginCapability.HooksGate, PluginCapability.AssignmentOptions]],
] as const;
type Entry = readonly [string, string, { readonly default: { readonly name?: string; readonly capabilities?: readonly string[] } }, readonly PluginCapabilityName[]];
const kernels: IKernel[] = [];
const folders: string[] = [];
const releases: (() => void)[] = [];
const registries = ["tools", "skills", "userPrompts", "agents", "commands", "ui", "hooks", "assignableAgents"] as const;
const capabilityRegistry: Partial<Record<PluginCapabilityName, RegistryKey>> = {
  [PluginCapability.ContributeTools]: "tools",
  [PluginCapability.ContributeSkills]: "skills",
  [PluginCapability.ContributePrompts]: "userPrompts",
  [PluginCapability.ContributeAgents]: "agents",
  [PluginCapability.ContributeCommands]: "commands",
  [PluginCapability.ContributeUi]: "ui",
  [PluginCapability.HooksGate]: "hooks",
  [PluginCapability.AssignmentOptions]: "assignableAgents",
};

function temp() {
  const folder = mkdtempSync(join(tmpdir(), "wave9-bundled-"));
  folders.push(folder);
  return folder;
}
function put(folder: string, file: string, content: string) {
  const path = join(folder, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}
const link = { slot: "app.nav.item", order: 1, kind: "link", label: "Offline", url: "https://offline.invalid" };
function fixture(entry: Entry) {
  const [module, id] = entry;
  const folder = temp();
  let options: Record<string, unknown> = {};
  if (id === "ui-directory") {
    put(folder, "offline.json", JSON.stringify({ id: "offline", ...link }));
    options = { directory: folder };
  } else if (id === "ui-plugins") {
    const result = ui.installPlugin(folder, { files: { "ui.plugin.json": JSON.stringify({
      id: "offline", name: "Offline", version: "1.0.0", contract: 1, manifestVersion: 1, source: "local",
      entries: [{ id: "offline.pin", ...link }],
    }) } }, { status: "active", host: { hostContract: UI_CONTRACT, hostVersion: "0.1.0" } });
    expect(result.ok).toBe(true);
    options = { directory: folder };
  } else if (id === "ui-tools") {
    options = { directory: folder };
  } else if (id === "bundles-directory") {
    put(folder, "offline/.claude-plugin/plugin.json", JSON.stringify({ name: "offline", version: "1.0.0" }));
    put(folder, "offline/skills/hello/SKILL.md", "---\ndescription: Offline greeting\n---\nHello offline.\n");
    put(folder, "offline/commands/greet.md", "---\ndescription: Offline prompt\n---\nGreet offline.\n");
    put(folder, "offline/agents/reviewer.agent.yaml", "version: 1\nagent: reviewer\ndescription: Offline reviewer\ninstructions: Review locally.\n");
    options = { directory: folder };
  } else if (id === "marketplace") {
    options = { stateDir: folder };
  }
  return { row: { id, module, options }, folder };
}
const storageRow = { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } };
const dataRow = { id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0 } };
async function boot(rows: IBootConfig["plugins"], extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}) {
  const kernel = await bootHarness({ plugins: rows, modules: BUNDLED_MODULES, reload: { cacheDir: temp() }, ...extra });
  kernels.push(kernel);
  return kernel;
}
async function mount(entry: Entry, extra: Pick<IBootConfig, "grants" | "onCapabilityDenied"> = {}) {
  const prepared = fixture(entry);
  const kernel = await boot(entry[1] === "council" ? [storageRow, dataRow] : [], extra);
  await kernel.mount(prepared.row);
  return { ...prepared, kernel };
}
function pluginOf(kernel: IKernel, id: string) {
  const row = kernel.snapshot().plugins.find(row => row.id === id);
  if (row === undefined) throw new Error(`${id} did not mount`);
  return row;
}
function owned(kernel: IKernel, owner: string) {
  const snapshot = kernel.snapshot();
  return Object.fromEntries(registries.map(key => [key, snapshot.registries[key]
    .filter(row => row.owner === owner).map(row => row.id).sort()]));
}
function grant(status: GrantStatus | "missing", bundleHash: string): GrantState | null {
  if (status === "missing") return null;
  if (status === GrantStatus.Requested) return { status, bundleHash, requestId: "wave9" };
  return status === GrantStatus.Granted
    ? { status, bundleHash, grantedBy: "wave9", grantedAt: 1, expiresAt: null, requestId: "wave9" }
    : { status, bundleHash, at: 1 };
}
const commandContext = (): ICommandContext => ({
  sessionId: "wave9-session", caller: { id: "wave9-user" }, host: {},
} as ICommandContext);

// State transitions under test: pending -> active when dependencies arrive;
// active -> unmounted -> active without duplicate surfaces; retained -> draining
// hides new-work surfaces until release. Only local fixtures and in-memory storage.
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  try { for (const kernel of kernels.splice(0)) await kernel.dispose(); }
  finally { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); }
});

describe("the seven bundled Wave Nine public entries", () => {
  test.each(ENTRIES)("%s preserves module identity and declared capabilities", (module, id, entry, capabilities) => {
    expect((BUNDLED_MODULES[module] as typeof entry).default).toBe(entry.default);
    expect(entry.default.name).toBe(id);
    expect(entry.default.capabilities).toEqual([...capabilities]);
  });

  test("root exports and SDK authoring share their public implementations and host runtime", () => {
    expect(ui.uiDirectory).toBe(directory.default);
    expect(ui.uiPlugins).toBe(plugins.default);
    expect(ui.scaffoldManifest).toBe(tools.scaffoldManifest);
    expect(marketplaceRoot.bundlesDirectory).toBe(bundles.default);
    expect(marketplaceRoot.marketplace).toBe(marketplace.default);
    expect(marketplaceRoot.MarketplaceService).toBe(marketplace.MarketplaceService);
    expect(councilRoot.COUNCIL_ID).toBe(council.default.name);
    expect(taskBoardRoot.default).toBe(taskBoard.default);
    expect(taskBoardRoot.TaskBoardOptionsSchema).toBe(taskBoard.TaskBoardOptionsSchema);
    expect(SdkContext).toBe(Context);
    expect(SdkService).toBe(Service);
  });

  test.each(ENTRIES)("%s mounts owned surfaces, tears down and remounts exactly once", async (module, idOfEntry, implementation, grants) => {
    const entry: Entry = [module, idOfEntry, implementation, grants];
    const { kernel, row } = await mount(entry);
    const capabilities = [...entry[3], ...(row.id === "council"
      ? Object.values(councilRoot.CouncilCollection).map(name => `${PluginCapability.Data}:${name}`) : [])];
    expect(pluginOf(kernel, row.id)).toMatchObject({ status: "active", trust: PluginTrust.Bundled, capabilities });
    const before = owned(kernel, row.id);
    for (const capability of entry[3]) {
      const registry = capabilityRegistry[capability];
      if (registry !== undefined) expect(before[registry]!.length).toBeGreaterThan(0);
    }
    const service = row.id === "marketplace" ? "marketplace" : row.id === "council" ? "councilConversation" : row.id === "task-board" ? "taskBoard" : undefined;
    if (service !== undefined) expect(kernel.root.get(service)).toBeDefined();
    await kernel.unmount(row.id);
    await waitFor(() => Object.values(owned(kernel, row.id)).every(ids => ids.length === 0), 1_000, `${row.id} teardown`, 5);
    if (service !== undefined) expect(kernel.root.get(service)).toBeUndefined();
    await kernel.mount(row);
    await waitFor(() => pluginOf(kernel, row.id).status === "active", 1_000, `${row.id} remount`, 5);
    expect(owned(kernel, row.id)).toEqual(before);
    const held = registries.map(key => kernel.root[key]);
    await kernel.dispose();
    for (const registry of held) expect(registry.list().filter(row => row.owner === entry[1])).toEqual([]);
  });
});

describe("Wave Nine capability grants on the real kernel", () => {
  for (const entry of ENTRIES) for (const capability of entry[3]) {
    const registry = capabilityRegistry[capability];
    if (registry === undefined) continue; // Council execution privileges have a bundled-only tier below.
    test.each(["missing", GrantStatus.Requested, GrantStatus.Denied, GrantStatus.Revoked, GrantStatus.Expired, GrantStatus.Granted] as const)(
      `${entry[1]} ${capability}: %s`, async status => {
        const denied: string[] = [];
        const { kernel, row } = await mount(entry, {
          grants: {
            trust: owner => owner === entry[1] ? PluginTrust.User : PluginTrust.Bundled,
            get: (owner, hash, requested) => grant(owner === entry[1] && (requested === capability || requested === legacyCapability(capability)) ? status : GrantStatus.Granted, hash),
          },
          onCapabilityDenied: (owner, requested) => denied.push(`${owner}:${requested}`),
        });
        const granted = status === GrantStatus.Granted;
        expect(pluginOf(kernel, row.id).trust).toBe(PluginTrust.User);
        expect(owned(kernel, row.id)[registry]!.length > 0).toBe(granted);
        expect(denied.includes(`${row.id}:${capability}`)).toBe(!granted);
        const catchesRefusal = row.id === "ui-directory" || row.id === "ui-plugins" || row.id === "bundles-directory";
        expect(pluginOf(kernel, row.id).status).toBe(granted || catchesRefusal ? "active" : "failed");
      },
    );
  }

  test.each([PluginCapability.InvokeModels, PluginCapability.SpawnSubagents] as const)(
    "Council %s stays bundled-only even with an explicit user grant", async capability => {
      const grants: NonNullable<IBootConfig["grants"]> = {
        trust: () => PluginTrust.User,
        get: (_owner, hash) => grant(GrantStatus.Granted, hash),
      };
      const { kernel } = await mount(ENTRIES[5], { grants });
      expect(pluginOf(kernel, "council")).toMatchObject({ status: "active", trust: PluginTrust.User });
      expect(() => requireCapability(kernel.lookupGuard("council"), capability)).toThrow("has no grant");
      const bundled = await mount(ENTRIES[5]);
      expect(() => requireCapability(bundled.kernel.lookupGuard("council"), capability)).not.toThrow();
    },
  );
});

describe("offline behavior through mounted Wave Nine entries", () => {
  test("UI tools read the local inventory and reject an unsupported operation", async () => {
    const { kernel } = await mount(ENTRIES[2]);
    const read = kernel.root.tools.require(UI_PLUGIN_TOOLS.read);
    const call = { signal: AbortSignal.timeout(3_000) };
    expect(JSON.parse(String(await read.handler({ op: "list" }, call)))).toEqual({ items: [] });
    expect(String(await read.handler({ op: "docs" }, call))).toContain("slots");
    await expect(Promise.resolve().then(() => read.handler({ op: "unsupported" }, call))).rejects.toThrow("needs `op`");
  });

  test("UI refuses an invalid manifest and a tampered installed plugin without registering either", async () => {
    for (const entry of [ENTRIES[0], ENTRIES[1]]) {
      const { row, folder } = fixture(entry);
      if (row.id === "ui-directory") put(folder, "offline.json", "{ invalid JSON");
      else put(folder, "offline/ui.plugin.json", "{}");
      const kernel = await boot([row]);
      expect(pluginOf(kernel, row.id).status).toBe("active");
      expect(kernel.root.ui.ids()).toEqual([]);
      expect(kernel.root.ui.refusals().length).toBeGreaterThan(0);
      await kernel.unmount(row.id);
      expect(kernel.root.ui.refusals()).toEqual([]);
    }
  });

  test("bundles expose local skills, prompts and agents without starting a service", async () => {
    const { kernel } = await mount(ENTRIES[3]);
    expect(owned(kernel, "bundles-directory")).toMatchObject({
      skills: ["offline:hello"], userPrompts: ["offline:greet"], agents: ["offline:reviewer"],
    });
    expect(kernel.root.skills.require("offline:hello").render()).toContain("Hello offline.");
    expect(kernel.root.get("mcp")).toBeUndefined();
  });

  test("Marketplace commands list an empty local store and refuse an unknown marketplace", async () => {
    const { kernel } = await mount(ENTRIES[4]);
    expect(await kernel.root.commands.require("plugin:marketplace-list").handler!({}, commandContext()))
      .toMatchObject({ ok: true, message: "No marketplace is added.", effects: [] });
    expect(await kernel.root.commands.require("plugin:marketplace-remove").handler!({ name: "absent" }, commandContext()))
      .toMatchObject({ ok: false });
    expect(kernel.root.marketplace.store.listInstalled()).toEqual([]);
  });

  test("Council waits for real data storage, reconnects, and fails closed without a host port", async () => {
    const { row } = fixture(ENTRIES[5]);
    const kernel = await boot([row]);
    expect(pluginOf(kernel, row.id).status).toBe("pending");
    await kernel.mount(dataRow);
    expect(pluginOf(kernel, row.id).status).toBe("pending");
    await kernel.mount(storageRow);
    await waitFor(() => pluginOf(kernel, row.id).status === "active", 3_000, "Council storage", 5);
    expect(await kernel.root.commands.require(councilRoot.COUNCIL_CONFIGURE_COMMAND).handler!({ roster: JSON.stringify({ members: [{ kind: "agent", agentId: "a" }], chair: { kind: "agent", agentId: "chair" } }) }, commandContext()))
      .toMatchObject({ ok: false, message: "Council is unavailable on this host." });
    expect(await kernel.root.commands.require("council:stop").handler!({ run: "absent" }, commandContext()))
      .toMatchObject({ ok: false, message: "This council is no longer running." });
    await kernel.unmount("data");
    await waitFor(() => pluginOf(kernel, row.id).status === "pending", 1_000, "Council data teardown", 5);
    expect(kernel.root.commands.ids()).toEqual([]);
    expect(kernel.root.get("councilConversation")).toBeUndefined();
    await kernel.mount(dataRow);
    await waitFor(() => pluginOf(kernel, row.id).status === "active", 3_000, "Council data remount", 5);
    expect(kernel.root.commands.ids()).toHaveLength(4);
    expect(kernel.root.councilConversation.runner).toBeInstanceOf(councilRoot.CouncilRunner);
  });

  test("Task Board publishes its gate and offers locally, and refuses use without storage", async () => {
    const { kernel } = await mount(ENTRIES[6]);
    expect(kernel.root.tools.ids().sort()).toEqual([ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE].sort());
    expect(kernel.root.hooks.ids()).toContain(`plugin:task-board:${ISSUE_GATE_HOOK_ID}`);
    const offer = kernel.root.assignableAgents.require(`plugin:task-board:${ISSUE_GATE_ASSIGNMENT_OPTIONS_ID}`);
    const scope = { sessionId: "wave9-session", projectId: null, agentId: "builder", leadId: null };
    expect(await offer.options(scope, AbortSignal.timeout(1_000))).toEqual({});
    expect(await offer.options({ ...scope, projectId: "wave9-project" }, AbortSignal.timeout(1_000)))
      .toEqual({ issue: "optional", taskFolder: "optional" });
    expect(kernel.root.ui.require("task-board/tasks").module?.plugin).toBe("task-board");
    expect(kernel.root.agentExtensions.forAgent("builder")).toHaveLength(1);
    await expect(Promise.resolve().then(() => kernel.root.tools.require(ISSUE_READ).handler({ op: "list" }, {
      signal: AbortSignal.timeout(3_000), extras: { conversationId: "wave9-session", caller: { id: "wave9-user" } },
    }))).rejects.toThrow("no storage plugin is mounted");
    expect(kernel.root.get("storage")).toBeUndefined();
    await kernel.unmount("task-board");
    expect(kernel.root.agentExtensions.forAgent("builder")).toEqual([]);
  });

  test.each([ENTRIES[5], ENTRIES[6]])("%s disables after draining and can cancel the drain without duplicate surfaces", async (module, idOfEntry, implementation, grants) => {
    const entry: Entry = [module, idOfEntry, implementation, grants];
    const { kernel } = await mount(entry);
    const id = entry[1];
    const release = kernel.retainRun(id);
    releases.push(release);
    const before = owned(kernel, id);
    const service = id === "council" ? "councilConversation" : "taskBoard";
    await kernel.replace(id, { enabled: false });
    await waitFor(() => pluginOf(kernel, id).status === "draining", 1_000, `${id} drain`, 5);
    if (id === "council") expect(kernel.root.commands.ids()).toEqual([]);
    else {
      expect(kernel.root.skills.get(taskBoardRoot.TASK_BOARD_SKILL_ID)).toBeUndefined();
      expect(kernel.root.ui.ids()).toEqual([]);
      expect(kernel.root.hooks.ids()).toEqual([]);
      expect(kernel.root.assignableAgents.ids()).toEqual([]);
    }
    expect(kernel.activeRuns(id)).toBe(1);
    expect(kernel.root.get(service)).toBeDefined();
    await kernel.replace(id, { enabled: true });
    expect(pluginOf(kernel, id).status).toBe("active");
    expect(owned(kernel, id)).toEqual(before);
    await kernel.replace(id, { enabled: false });
    release();
    await waitFor(() => pluginOf(kernel, id).status === "disabled", 1_000, `${id} drained`, 5);
    expect(kernel.root.get(service)).toBeUndefined();
    expect(kernel.activeRuns(id)).toBe(0);
    expect(Object.values(owned(kernel, id)).flat()).toEqual([]);
  });
});
