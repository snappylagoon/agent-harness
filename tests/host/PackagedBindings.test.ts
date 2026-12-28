import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { configureHostReleases } from "@agent-harness/host/PluginBindings";
import { dataBindings, toolBindings } from "@agent-harness/host/WaveFiveBindings";
import { councilBindings, marketplaceBindings, taskBoardBindings, uiBindings } from "@agent-harness/host/WaveNineBindings";
import { agentBindings, mcpBindings, scriptToolsBindings } from "@agent-harness/host/WaveSixBindings";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { GrantStatus, PluginCapability, PluginTrust, RowSource, bootHarness } from "@agent-harness/kernel";
import type { PluginCapabilityName } from "@agent-harness/kernel";
import { runRelease } from "../../scripts/PluginRelease";

const REPO = resolve(import.meta.dir, "../..");
const ROSTER = JSON.stringify({
  members: [{ kind: "agent", agentId: "a", harness: HARNESS_NAME }],
  chair: { kind: "agent", agentId: "chair", harness: HARNESS_NAME },
});
const COMMAND_CONTEXT = {
  sessionId: "packaged-session",
  caller: { id: "packaged-user" },
  host: { councilPort: { prepare: async () => ({ sessionType: "council" }) } },
} as never;
const BINDING_MISSING = "council: configureCouncilUiBindings or configureCouncilBindings must be called before using UI helpers";
const ROSTER_SAVED = { ok: true, message: "Council roster saved", effects: [] };
const BINDING_PLUGINS = ["agent", "council", "data", "marketplace", "mcp", "providers", "script-tools", "seams", "task-board", "tools", "ui"] as const;
const temps: string[] = [];

afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function link(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

async function releasePlugins(names: readonly string[]): Promise<Readonly<Record<string, string>>> {
  const out = temp("plugin-releases-");
  link(join(REPO, "node_modules"), join(out, "node_modules"));
  for (const name of names) {
    await runRelease({ folder: join(REPO, "plugins", name), out, dryRun: false, timeoutSeconds: 30 }, () => {});
  }
  return Object.fromEntries(names.map((name) => [name, join(out, name)]));
}

async function releaseCouncil(): Promise<string> {
  return (await releasePlugins(["council"])).council!;
}

function plugins(councilModule: string, source?: typeof RowSource.Marketplace) {
  return [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
    { id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0 } },
    { id: "council", module: councilModule, ...(source === undefined ? {} : { source }) },
  ];
}

function effectiveOf(kernel: Awaited<ReturnType<typeof bootHarness>>): readonly PluginCapabilityName[] {
  const guard = kernel.lookupGuard("council");
  return typeof guard.effective === "function" ? guard.effective() : guard.effective;
}

function fakeCouncilBindingRelease(marker: string): string {
  const dir = temp("council-binding-");
  writeFileSync(
    join(dir, "index.js"),
    `Reflect.set(globalThis, ${JSON.stringify(marker)}, true);\nexport function configureCouncilBindings() {}\n`,
  );
  return dir;
}

describe("packaged bindings", () => {
  test("official host-supplied release binds the actual loaded module, runs a command, reloads and disposes", async () => {
    const release = await releaseCouncil();
    const host = await configureHostReleases([release]);
    expect(host.hostReleases).toEqual([release]);
    const loaded = await import(pathToFileURL(join(release, "HostBindings.js")).href) as {
      getCouncilBindings(): Readonly<Record<string, unknown>>;
    };
    expect(loaded.getCouncilBindings().BuiltinTool).toBe(councilBindings.BuiltinTool);

    const kernel = await bootHarness({
      plugins: plugins(join(release, "Council.js")),
      ...host,
      reload: { cacheDir: temp("council-packaged-cache-") },
    });
    try {
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")).toMatchObject({
        status: "active",
        trust: PluginTrust.Bundled,
      });
      expect(effectiveOf(kernel)).toEqual(expect.arrayContaining([PluginCapability.InvokeModels, PluginCapability.SpawnSubagents]));
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual(ROSTER_SAVED);

      const marker = `__packaged_bindings_reload_${Date.now()}`;
      appendFileSync(join(release, "Council.js"), `\nReflect.set(globalThis, ${JSON.stringify(marker)}, true);\n`);
      expect((await kernel.reload("council")).status).toBe("applied");
      expect(Reflect.get(globalThis, marker)).toBe(true);
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")?.status).toBe("active");
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual(ROSTER_SAVED);
      expect(kernel.root.get("councilConversation")).toBeDefined();
      Reflect.deleteProperty(globalThis, marker);
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
    expect(kernel.root.get("councilConversation")).toBeUndefined();
  }, 60_000);

  test("a same-name fixture in the launch folder cannot shadow source host bindings or break shared identity", async () => {
    const launch = temp("council-shadow-launch-");
    const shadow = join(launch, "node_modules", `@${HARNESS_NAME}`, "plugin-council");
    mkdirSync(join(shadow, "src"), { recursive: true });
    writeFileSync(join(shadow, "package.json"), JSON.stringify({
      name: "@agent-harness/plugin-council",
      type: "module",
      exports: { ".": "./src/index.ts", "./HostBindings": "./src/HostBindings.ts" },
    }));
    writeFileSync(join(shadow, "src", "index.ts"), "export {};\n");
    writeFileSync(join(shadow, "src", "HostBindings.ts"), "export function configureCouncilBindings() { throw new Error('shadow fixture used'); }\n");
    const previous = process.cwd();
    let kernel: Awaited<ReturnType<typeof bootHarness>> | undefined;
    try {
      process.chdir(launch);
      kernel = await bootHarness({
        baseUrl: pathToFileURL(`${REPO}/`).href,
        plugins: plugins("@agent-harness/plugin-council/Council"),
        reload: { cacheDir: temp("council-shadow-cache-") },
      });
    } finally {
      process.chdir(previous);
    }
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([
        ["storage", "active"],
        ["data", "active"],
        ["council", "active"],
      ]);
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual(ROSTER_SAVED);
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  test.each([
    ["user path impostor", undefined],
    ["marketplace impostor", RowSource.Marketplace],
  ] as const)("a %s is never trusted or bound by id, path suffix or manifest", async (_label, source) => {
    const official = await releaseCouncil();
    const host = await configureHostReleases([official]);
    const out = temp("council-impostor-");
    link(join(REPO, "node_modules"), join(out, "node_modules"));
    const impostor = join(out, "council");
    cpSync(official, impostor, { recursive: true });

    const kernel = await bootHarness({
      plugins: plugins(join(impostor, "Council.js"), source),
      ...host,
      grants: {
        get: (_owner, bundleHash, capability) => ({
          status: GrantStatus.Granted,
          bundleHash,
          grantedBy: "test",
          grantedAt: 1,
          expiresAt: null,
          requestId: capability,
        }),
      },
      reload: { cacheDir: temp("council-impostor-cache-") },
    });
    try {
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")).toMatchObject({
        status: "active",
        trust: source === undefined ? PluginTrust.User : PluginTrust.Marketplace,
      });
      const effective = effectiveOf(kernel);
      expect(effective).not.toContain(PluginCapability.InvokeModels);
      expect(effective).not.toContain(PluginCapability.SpawnSubagents);
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual({
        ok: false,
        message: BINDING_MISSING,
      });
    } finally {
      await kernel.dispose();
    }
  }, 60_000);

  test("discovers and configures released bindings for all 11 official binding plugins", async () => {
    const roots = await releasePlugins(BINDING_PLUGINS);
    const host = await configureHostReleases(BINDING_PLUGINS.map((name) => roots[name]!));
    expect(host.hostReleases).toHaveLength(BINDING_PLUGINS.length);
    const load = (name: string, file: string): Promise<Record<string, any>> =>
      import(pathToFileURL(join(roots[name]!, file)).href) as Promise<Record<string, any>>;

    const agent = await load("agent", "index.js");
    expect(agent.compactedLoop()).toBeDefined();

    const council = await load("council", "HostBindings.js");
    expect(council.getCouncilBindings().BuiltinTool).toBe(councilBindings.BuiltinTool);

    const data = await load("data", "HostBindings.js");
    expect(data.dataBindings().storageOf).toBe(dataBindings.storageOf);

    const marketplace = await load("marketplace", "HostBindings.js");
    expect(marketplace.getMarketplaceBindings().skillFolders).toBe(marketplaceBindings.skillFolders);

    const mcp = await load("mcp", "HostBindings.js");
    expect(mcp.mcpBindings().registerRuntime).toBe(mcpBindings.registerRuntime);

    const providers = await load("providers", "index.js");
    const provider = { id: "test-provider", protocol: "openai", name: "Test" };
    const entry = providers.bindingEntry(provider, () => ({}));
    const context = { effect: () => {}, providers: { list: () => [{ id: provider.id, entry }] }, models: { list: () => [] } };
    expect(() => providers.registryCatalogue(context).providers()).not.toThrow();

    const scriptTools = await load("script-tools", "HostBindings.js");
    expect(scriptTools.getScriptToolsBindings().runScript).toBe(scriptToolsBindings.runScript);

    const seams = await load("seams", "Extractors.js");
    expect(seams.buildExtractors({ defaults: true }).kind).toBe("default");

    const taskBoard = await load("task-board", "HostBindings.js");
    expect(taskBoard.getTaskBoardBindings().scrubPatterns).toBe(taskBoardBindings.scrubPatterns);

    const tools = await load("tools", "HostBindings.js");
    expect(tools.getToolBindings().tool).toBe(toolBindings.tool);

    const ui = await load("ui", "HostBindings.js");
    expect(ui.getUiBindings().acceptsRisk).toBe(uiBindings.acceptsRisk);

    expect(agentBindings.AiAgent).toBeDefined();
    expect(Object.keys(councilBindings)).toContain("BuiltinTool");
  }, 60_000);

  test("prefers the explicit HostBindings subpath over executing the release root index", async () => {
    const release = await releaseCouncil();
    const marker = `__packaged_root_index_${Date.now()}`;
    appendFileSync(join(release, "index.js"), `\nReflect.set(globalThis, ${JSON.stringify(marker)}, true);\n`);
    await configureHostReleases([release]);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    const loaded = await import(pathToFileURL(join(release, "HostBindings.js")).href) as {
      getCouncilBindings(): Readonly<Record<string, unknown>>;
    };
    expect(loaded.getCouncilBindings().BuiltinTool).toBe(councilBindings.BuiltinTool);
    Reflect.deleteProperty(globalThis, marker);
  }, 60_000);

  test("does not execute a release whose root index has no binding export", async () => {
    const marker = `__packaged_non_binding_${Date.now()}`;
    const dir = temp("council-non-binding-");
    writeFileSync(
      join(dir, "plugin.json"),
      JSON.stringify({ id: "council", title: "Council", description: "Impostor", version: "0.1.0", author: HARNESS_NAME, category: "review" }),
    );
    writeFileSync(
      join(dir, "index.js"),
      `// export { configureCouncilBindings }\nReflect.set(globalThis, ${JSON.stringify(marker)}, true);\nexport default { name: "council", apply() {} };\n`,
    );
    await configureHostReleases([dir]);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    Reflect.deleteProperty(globalThis, marker);
  }, 60_000);

  test.each([
    ["blank root", [""]],
    ["whitespace root", ["   "]],
    ["blank root after a valid release", ["__VALID__", "  "]],
  ] as const)("refuses %s before importing any binding module", async (_label, roots) => {
    const marker = `__packaged_blank_root_${Date.now()}`;
    const valid = fakeCouncilBindingRelease(marker);
    const supplied = roots.map((root) => (root === "__VALID__" ? valid : root));
    await expect(configureHostReleases(supplied)).rejects.toThrow("non-empty release folder paths");
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    Reflect.deleteProperty(globalThis, marker);
  }, 60_000);

  test.each([["HostBindings.js"], ["index.js"]] as const)(
    "refuses a junction escaping the release folder for %s before import",
    async (bindingFile) => {
      const marker = `__packaged_escape_${Date.now()}`;
      const valid = fakeCouncilBindingRelease(marker);
      const outside = temp("binding-outside-");
      writeFileSync(
        join(outside, "binding.js"),
        `Reflect.set(globalThis, ${JSON.stringify(marker)}, true);\nexport function configureCouncilBindings() {}\n`,
      );
      const escaped = temp("binding-escape-");
      if (bindingFile === "index.js") {
        // A non-binding sibling would otherwise be inspected before the escape.
        mkdirSync(join(escaped, "unused"));
        link(outside, join(escaped, "index.js"));
      } else {
        link(outside, join(escaped, "HostBindings.js"));
      }
      await expect(configureHostReleases([valid, escaped])).rejects.toThrow("escapes its release folder");
      expect(Reflect.get(globalThis, marker)).toBeUndefined();
      Reflect.deleteProperty(globalThis, marker);
    },
    60_000,
  );
});
