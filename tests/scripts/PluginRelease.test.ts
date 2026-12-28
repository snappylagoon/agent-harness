import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { EntrySelectionCode, bootHarness, loadPluginManifest, selectPluginEntry } from "@agent-harness/kernel";

import { hashBytes, hashFile, parseArgs, releaseAssets, releaseLayout, runRelease } from "../../scripts/PluginRelease";

const REPO = resolve(import.meta.dir, "../..");
const CLOCK = join(REPO, "plugins/clock");
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function link(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

async function releaseClock(): Promise<string> {
  const out = mkdtempSync(join(tmpdir(), "plugin-release-clock-"));
  temps.push(out);
  await runRelease({ folder: CLOCK, out, dryRun: false, timeoutSeconds: 30 }, () => {});
  link(join(REPO, "node_modules"), join(out, "node_modules"));
  return join(out, "clock");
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
    expect(readdirSync(release).sort()).toEqual(["Manual.js", "System.js", "index.js", "plugin.json"]);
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
