import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { EntrySelectionCode, GrantStatus, PluginTrust, bootHarness, loadPluginManifest, selectPluginEntry } from "@agent-harness/kernel";
import { councilBindings } from "@agent-harness/host/WaveNineBindings";

import { releaseLayout as toolingReleaseLayout, runRelease as toolingRunRelease } from "@agent-harness/plugin-lint/PluginRelease";
import { hashBytes, hashFile, parseArgs, releaseAssets, releaseLayout, runRelease } from "../../scripts/PluginRelease";

const REPO = resolve(import.meta.dir, "../..");
const CLOCK = join(REPO, "plugins/clock");
const COUNCIL = join(REPO, "plugins/council");
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function link(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

async function releasePlugin(folder: string): Promise<string> {
  const out = mkdtempSync(join(tmpdir(), "plugin-release-"));
  temps.push(out);
  await runRelease({ folder, out, dryRun: false, timeoutSeconds: 30 }, () => {});
  link(join(REPO, "node_modules"), join(out, "node_modules"));
  const loaded = loadPluginManifest(folder);
  if (!loaded.ok) throw new Error(loaded.errors.map((error) => error.message).join("; "));
  return join(out, loaded.manifest.id);
}

function moduleGraph(release: string, entry: string): ReadonlyMap<string, string> {
  const seen = new Map<string, string>();
  const pending = [entry];
  while (pending.length > 0) {
    const rel = pending.pop()!;
    if (seen.has(rel)) continue;
    const file = join(release, rel);
    if (!existsSync(file)) throw new Error(`missing release module ${rel}`);
    const text = readFileSync(file, "utf8");
    seen.set(rel, text);
    for (const match of text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
      const specifier = match[1]!;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        pending.push(posix.normalize(posix.join(posix.dirname(rel), specifier)));
      }
    }
  }
  return seen;
}

async function releaseClock(): Promise<string> {
  return releasePlugin(CLOCK);
}

type Shape = { readonly manifest: boolean; readonly styles: "none" | "root" | "src" };

function makeFolder(shape: Shape): string {
  const dir = mkdtempSync(join(tmpdir(), "plugin-release-"));
  temps.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@agent-harness/plugin-demo", version: "1.2.3", description: "Demo plugin", exports: { ".": "./src/index.ts" } }));
  writeFileSync(join(dir, "src", "index.ts"), 'export default { name: "demo" };\n');
  if (shape.manifest) {
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ id: "demo", title: "Demo", description: "Own manifest", version: "1.2.3" }));
  }
  if (shape.styles === "root") {
    writeFileSync(join(dir, "styles.css"), "a{}\n");
  } else if (shape.styles === "src") {
    writeFileSync(join(dir, "src", "styles.css"), "b{}\n");
  }
  return dir;
}

describe("tooling ownership", () => {
  it("the script re-exports the release producer from the plugin-lint public entry", () => {
    expect(releaseLayout).toBe(toolingReleaseLayout);
    expect(runRelease).toBe(toolingRunRelease);
  });
});

describe("release layout", () => {
  it.each([
    [{ manifest: false, styles: "none" }, ["plugin.json", "index.js"]],
    [{ manifest: true, styles: "none" }, ["plugin.json", "index.js"]],
    [{ manifest: false, styles: "root" }, ["plugin.json", "index.js", "styles.css"]],
    [{ manifest: true, styles: "src" }, ["plugin.json", "index.js", "styles.css"]],
  ] as [Shape, string[]][])("%j gives %j", (shape, expected) => {
    expect(releaseAssets(makeFolder(shape))).toEqual(expected);
  });

  it("derives the manifest from package.json when plugin.json is missing", () => {
    const plan = releaseLayout(makeFolder({ manifest: false, styles: "none" }));
    expect(plan.id).toBe("demo");
    expect(plan.manifest.description).toBe("Demo plugin");
    expect(plan.manifest.entry).toBe("index.js");
    expect(plan.entrySource).toBe("./src/index.ts");
    expect(plan.assets[0]!.source).toBeUndefined();
  });

  it("uses the own plugin.json as the manifest source", () => {
    const plan = releaseLayout(makeFolder({ manifest: true, styles: "none" }));
    expect(plan.manifest.description).toBe("Own manifest");
    expect(plan.assets[0]!.source).toBeDefined();
  });
});

describe("arguments", () => {
  it.each([
    [["pkg"], { folder: "pkg", out: "dist/plugins", dryRun: false, timeoutSeconds: 120 }],
    [["pkg", "--dry-run", "--out", "o", "--timeout", "5"], { folder: "pkg", out: "o", dryRun: true, timeoutSeconds: 5 }],
  ])("%j", (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [["a", "b"]], [["a", "--nope"]], [["a", "--timeout", "0"]], [["a", "--out"]]])("%j is refused", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});

describe("running", () => {
  it("--dry-run writes nothing and prints source hashes", async () => {
    const dir = makeFolder({ manifest: true, styles: "root" });
    const out = join(dir, "out");
    const lines: string[] = [];
    await runRelease({ folder: dir, out, dryRun: true, timeoutSeconds: 10 }, (line) => lines.push(line));
    expect(existsSync(out)).toBe(false);
    expect(lines).toContain(`${hashFile(join(dir, "src", "index.ts"))}  index.js`);
    expect(lines.some((line) => /^\[\d+\.\ds\] /.test(line))).toBe(true);
  });

  it("builds the release folder with the layout files and their hashes", async () => {
    const dir = makeFolder({ manifest: false, styles: "root" });
    const out = join(dir, "out");
    const lines: string[] = [];
    await runRelease({ folder: dir, out, dryRun: false, timeoutSeconds: 30 }, (line) => lines.push(line));
    const release = join(out, "demo");
    expect(readdirSync(release).sort()).toEqual(["index.js", "plugin.json", "styles.css"]);
    expect(JSON.parse(readFileSync(join(release, "plugin.json"), "utf8")).entry).toBe("index.js");
    expect(lines).toContain(`${hashBytes(readFileSync(join(release, "styles.css")))}  styles.css`);
  });
});

describe("multi-entry releases", () => {
  it("builds each manifest entry and preserves named exports", async () => {
    const release = await releaseClock();
    expect(readdirSync(release).sort()).toEqual(["Manual.js", "System.js", "chunks", "index.js", "plugin.json"]);
    const loaded = loadPluginManifest(release);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.errors.map((error) => error.message).join("; "));
    expect(loaded.manifest.entry).toBeUndefined();
    expect(Object.keys(loaded.manifest.entries ?? {})).toEqual(["System", "Manual"]);
    const root = await import(pathToFileURL(join(release, "index.js")).href) as Record<string, unknown>;
    expect(Object.keys(root).sort()).toEqual(["ManualClockService", "SystemClockService", "manualClock", "systemClock"]);
    const system = await import(pathToFileURL(join(release, "System.js")).href) as {
      default?: { name?: string; apply?: unknown };
      SystemClockService?: unknown;
    };
    expect(system.default?.name).toBe("clock-system");
    expect(typeof system.default?.apply).toBe("function");
    expect(typeof system.SystemClockService).toBe("function");
    const manual = await import(pathToFileURL(join(release, "Manual.js")).href) as {
      default?: { name?: string; apply?: unknown };
      ManualClockService?: unknown;
    };
    expect(manual.default?.name).toBe("clock-manual");
    expect(typeof manual.default?.apply).toBe("function");
    expect(typeof manual.ManualClockService).toBe("function");
  });

  it("selects packaged entries and rejects unknown names", async () => {
    const release = await releaseClock();
    const loaded = loadPluginManifest(release);
    if (!loaded.ok) throw new Error(loaded.errors.map((error) => error.message).join("; "));
    expect(selectPluginEntry(loaded.manifest, "System", "0.1.0")).toEqual({ ok: true, name: "clock-system", capabilities: [] });
    expect(selectPluginEntry(loaded.manifest, "Manual", "0.1.0")).toEqual({ ok: true, name: "clock-manual", capabilities: [] });
    expect(selectPluginEntry(loaded.manifest, "Missing", "0.1.0")).toEqual({
      ok: false,
      code: EntrySelectionCode.UnknownEntry,
      message: 'the plugin has no entry named "Missing"',
    });
    expect(releaseLayout(CLOCK).entries.map((entry) => [entry.key, entry.outFile])).toEqual([
      ["System", "System.js"],
      ["Manual", "Manual.js"],
    ]);
  });

  it("rejects a manifest entry that has no package export", () => {
    const dir = makeFolder({ manifest: true, styles: "none" });
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({
      id: "demo",
      title: "Demo",
      description: "Demo plugin",
      version: "1.2.3",
      category: "other",
      experimental: false,
      capabilities: [],
      entries: { System: { name: "demo-system" } },
    }));
    expect(() => releaseLayout(dir)).toThrow('manifest entry "System" needs a package export "./System"');
  });

  it("boots the packaged System entry through the real loader and disposes it", async () => {
    const release = await releaseClock();
    const entry = releaseLayout(CLOCK).entries.find((one) => one.key === "System");
    if (entry === undefined) throw new Error("missing System release entry");
    const kernel = await bootHarness({ plugins: [{ id: "clock", module: join(release, entry.outFile) }] });
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([["clock", "active"]]);
      const now = kernel.root.clock.now();
      expect(now).toBeInstanceOf(Date);
      expect(Math.abs(now.getTime() - Date.now())).toBeLessThan(5_000);
      expect((await kernel.reload("clock")).status).toBe("unchanged");
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "clock")?.status).toBe("active");
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
    expect((kernel.root as unknown as { clock?: unknown }).clock).toBeUndefined();
  });

  it("boots the packaged Manual entry through the real loader, executes, reloads and disposes", async () => {
    const release = await releaseClock();
    const entry = releaseLayout(CLOCK).entries.find((one) => one.key === "Manual");
    if (entry === undefined) throw new Error("missing Manual release entry");
    const kernel = await bootHarness({
      plugins: [{ id: "manual", module: join(release, entry.outFile), options: { start: "2031-05-06T07:08:09Z" } }],
    });
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([["manual", "active"]]);
      expect(kernel.root.clock.now().toISOString()).toBe("2031-05-06T07:08:09.000Z");
      await kernel.root.clock.sleep(30);
      expect(kernel.root.clock.now().toISOString()).toBe("2031-05-06T07:08:39.000Z");
      expect((await kernel.reload("manual")).status).toBe("unchanged");
      await kernel.replace("manual", { options: { start: "2040-02-03T04:05:06Z" } });
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "manual")?.status).toBe("active");
      expect(kernel.root.clock.now().toISOString()).toBe("2040-02-03T04:05:06.000Z");
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
    expect((kernel.root as unknown as { clock?: unknown }).clock).toBeUndefined();
  });
});

describe("Council packaged release", () => {
  it("releases server, browser and host-binding entries with browser isolation", async () => {
    const release = await releasePlugin(COUNCIL);
    expect(readdirSync(release).sort()).toEqual(["Council.js", "HostBindings.js", "Ui.js", "chunks", "index.js", "plugin.json"]);
    const loaded = loadPluginManifest(release);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.errors.map((error) => error.message).join("; "));
    expect(loaded.manifest.entry).toBeUndefined();
    expect(Object.keys(loaded.manifest.entries ?? {})).toEqual(["Council"]);
    expect(selectPluginEntry(loaded.manifest, "Council", "0.1.0")).toEqual({
      ok: true,
      name: "council",
      capabilities: ["contribute_commands", "invoke_models", "spawn_subagents"],
    });
    const ui = await import(pathToFileURL(join(release, "Ui.js")).href) as Record<string, unknown>;
    expect(typeof ui.configureCouncilUiBindings).toBe("function");
    expect(typeof ui.builtInPreset).toBe("function");
    const graph = moduleGraph(release, "Ui.js");
    expect(graph.has("Council.js")).toBe(false);
    expect(graph.has("HostBindings.js")).toBe(false);
    for (const [file, text] of graph) {
      expect(text, file).not.toContain("@agent-harness/plugin-sdk");
      expect(text, file).not.toContain("councilConversation");
      expect(text, file).not.toContain("getCouncilBindings");
      expect(text, file).not.toContain("councilHostBindingNames");
      expect(text, file).not.toContain("configureCouncilBindings(");
      expect(text, file).not.toMatch(/from\s+["'](?:node:|bun:)/);
    }
  });

  it("binds the released module to host services, dispatches commands, reloads and disposes", async () => {
    await import("@agent-harness/host/PluginBindings");
    const release = await releasePlugin(COUNCIL);
    const bindings = await import(pathToFileURL(join(release, "HostBindings.js")).href) as {
      configureCouncilBindings(value: unknown): void;
      getCouncilBindings(): Record<string, unknown>;
    };
    expect(() => bindings.getCouncilBindings()).toThrow("configureCouncilBindings must be called");
    const cache = mkdtempSync(join(tmpdir(), "council-release-loader-"));
    temps.push(cache);
    const kernel = await bootHarness({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
        { id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0 } },
        { id: "council", module: join(release, "Council.js"), options: {} },
      ],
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
      reload: { cacheDir: cache, shared: [release] },
    });
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([
        ["storage", "active"],
        ["data", "active"],
        ["council", "active"],
      ]);
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")?.trust).toBe(PluginTrust.User);
      const handler = kernel.root.commands.require("council:configure").handler!;
      const context = {
        sessionId: "s1",
        caller: { id: "user" },
        host: { councilPort: { prepare: async () => ({ sessionType: "council" }) } },
      } as never;
      const roster = JSON.stringify({
        members: [{ kind: "agent", agentId: "a", harness: HARNESS_NAME }],
        chair: { kind: "agent", agentId: "chair", harness: HARNESS_NAME },
      });
      expect(await handler({ roster }, context)).toEqual({
        ok: false,
        message: "council: configureCouncilUiBindings or configureCouncilBindings must be called before using UI helpers",
      });
      bindings.configureCouncilBindings(councilBindings);
      expect(bindings.getCouncilBindings().BuiltinTool).toBe(councilBindings.BuiltinTool);
      expect(await handler({ roster }, context)).toEqual({ ok: true, message: "Council roster saved", effects: [] });
      expect((await kernel.reload("council")).status).toBe("unchanged");
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")?.status).toBe("active");
      expect(kernel.root.get("councilConversation")).toBeDefined();
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
    expect(kernel.root.get("councilConversation")).toBeUndefined();
  }, 30_000);
});

describe("case-distinct plugin exports", () => {
  it("keeps ./Ui, ./ui and ./Pane as distinct portable files and preserves React as a host peer", async () => {
    const release = await releasePlugin(join(REPO, "plugins/task-board"));
    const plan = releaseLayout(join(REPO, "plugins/task-board"));
    const entries = new Map(plan.entries.map((entry) => [entry.key, entry]));
    expect(entries.get("Ui")).toMatchObject({ source: "./src/Ui.ts", outFile: "Ui.export.js" });
    expect(entries.get("ui")).toMatchObject({ source: "./src/ui/TaskBoardPane.tsx", outFile: "ui.export-2.js" });
    expect(entries.get("Pane")).toMatchObject({ source: "./src/Pane.tsx", outFile: "Pane.js" });
    expect(entries.get("Ui")!.outFile).not.toBe(entries.get("ui")!.outFile);
    expect(readdirSync(release).sort()).toEqual(["AgentExtensions.js", "Assignment.js", "Delegation.js", "Gate.js", "HostBindings.js", "Pane.js", "Service.js", "Skills.js", "TaskBoard.js", "Ui.export.js", "chunks", "index.js", "plugin.json", "ui.export-2.js"]);
    const taskBoard = await import(pathToFileURL(join(release, entries.get("TaskBoard")!.outFile)).href) as { default?: { name?: string } };
    expect(taskBoard.default?.name).toBe("task-board");
    const ui = await import(pathToFileURL(join(release, entries.get("Ui")!.outFile)).href) as Record<string, unknown>;
    expect(typeof ui.registerTaskBoardUi).toBe("function");
    const pane = await import(pathToFileURL(join(release, entries.get("ui")!.outFile)).href) as Record<string, unknown>;
    const paneAlias = await import(pathToFileURL(join(release, entries.get("Pane")!.outFile)).href) as Record<string, unknown>;
    expect(typeof pane.default).toBe("function");
    expect(paneAlias.default).toBe(pane.default);
    const paneText = [...moduleGraph(release, entries.get("ui")!.outFile).values()].join(String.fromCharCode(10));
    expect(paneText).toContain("from \"react\"");
    expect(paneText).not.toContain("node_modules/.bun/react");
    const uiText = [...moduleGraph(release, entries.get("Ui")!.outFile).values()].join(String.fromCharCode(10));
    expect(uiText).not.toContain("createElement");
    expect(plan.manifest.entries?.TaskBoard?.name).toBe("task-board");
  });
});
