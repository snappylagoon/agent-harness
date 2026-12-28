import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { bootHarness, legacyPluginSource, PluginKind, pluginKind, PluginTrust } from "@agent-harness/kernel";

const ROOT = resolve(import.meta.dir, "../..");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function workspace(workspaces: readonly string[] = ["packages/*", "apps/*", "plugins/*", "tooling/*"]): string {
  const root = mkdtempSync(join(tmpdir(), "legacy-source-"));
  roots.push(root);
  write(join(root, "package.json"), JSON.stringify({ name: HARNESS_NAME, private: true, workspaces }));
  return root;
}

function plugin(
  root: string,
  id: string,
  options: { readonly name?: string; readonly source?: Readonly<Record<string, string>> } = {},
): string {
  const folder = join(root, "plugins", id);
  write(
    join(folder, "package.json"),
    JSON.stringify({ name: options.name ?? `@agent-harness/plugin-${id}`, version: "0.1.0", type: "module" }),
  );
  for (const [file, content] of Object.entries(options.source ?? { "System.ts": 'export default { name: "fixture", apply() {} };\n' })) {
    write(join(folder, "src", file), content);
  }
  return folder;
}

const real = (path: string): string => realpathSync.native(path);

describe("legacyPluginSource", () => {
  test.each([
    ["an explicit System.ts source", "System.ts", "System.ts"],
    ["an explicit Manual.ts source", "Manual.ts", "Manual.ts"],
    ["an extensionless source", "Manual", "Manual.ts"],
    ["a nested source", "nested/Helper.ts", "nested/Helper.ts"],
  ] as const)("resolves %s to the relocated plugin source", (_label, oldFile, newFile) => {
    const root = workspace();
    plugin(root, "clock", {
      source: {
        "System.ts": "export default { name: \"clock-system\", apply() {} };\n",
        "Manual.ts": "export default { name: \"clock-manual\", apply() {} };\n",
        "nested/Helper.ts": "export const helper = true;\n",
      },
    });
    const oldPath = join(root, "packages", "plugin-clock", "src", oldFile);
    expect(legacyPluginSource(oldPath, root)).toBe(real(join(root, "plugins", "clock", "src", newFile)));
  });

  test("keeps an existing old source instead of falling back", () => {
    const root = workspace();
    plugin(root, "clock", { source: { "System.ts": "export default { name: \"new\", apply() {} };\n" } });
    const oldPath = join(root, "packages", "plugin-clock", "src", "System.ts");
    write(oldPath, "export default { name: \"old\", apply() {} };\n");
    expect(legacyPluginSource(oldPath, root)).toBeUndefined();
  });

  test.each([
    ["a missing source target", (root: string) => {
      plugin(root, "clock", { source: { "Manual.ts": "export default { name: \"manual\", apply() {} };\n" } });
      return join(root, "packages", "plugin-clock", "src", "System.ts");
    }],
    ["a missing plugin package", (root: string) => join(root, "packages", "plugin-clock", "src", "System.ts")],
    ["a wrong package identity", (root: string) => {
      plugin(root, "clock", { name: "@agent-harness/plugin-other" });
      return join(root, "packages", "plugin-clock", "src", "System.ts");
    }],
    ["an unanchored workspace manifest", (root: string) => {
      plugin(root, "clock", { source: { "System.ts": "export default { name: \"clock\", apply() {} };\n" } });
      write(join(root, "package.json"), JSON.stringify({ name: HARNESS_NAME, workspaces: ["packages/*"] }));
      return join(root, "packages", "plugin-clock", "src", "System.ts");
    }],
    ["a path outside the legacy src folder", (root: string) => {
      plugin(root, "clock", { source: { "System.ts": "export default { name: \"clock\", apply() {} };\n" } });
      return join(root, "packages", "plugin-clock", "System.ts");
    }],
    ["a traversal outside the legacy packages root", (root: string) => {
      plugin(root, "clock", { source: { "System.ts": "export default { name: \"clock\", apply() {} };\n" } });
      return join(root, "packages", "plugin-clock", "src", "..", "..", "..", "outside.ts");
    }],
  ] as const)("rejects %s", (_label, oldPathOf) => {
    const root = workspace();
    expect(legacyPluginSource(oldPathOf(root), root)).toBeUndefined();
  });

  test("rejects a non-workspace anchor", () => {
    const root = mkdtempSync(join(tmpdir(), "legacy-source-bare-"));
    roots.push(root);
    plugin(root, "clock", { source: { "System.ts": "export default { name: \"clock\", apply() {} };\n" } });
    expect(legacyPluginSource(join(root, "packages", "plugin-clock", "src", "System.ts"), root)).toBeUndefined();
  });

  test("rejects a symlinked source folder that leaves the package", () => {
    const root = workspace();
    const folder = plugin(root, "clock", { source: { "Other.ts": "export const other = true;\n" } });
    const outside = mkdtempSync(join(tmpdir(), "legacy-source-outside-"));
    roots.push(outside);
    write(join(outside, "System.ts"), "export default { name: \"outside\", apply() {} };\n");
    symlinkSync(outside, join(folder, "src", "linked"), process.platform === "win32" ? "junction" : "dir");
    expect(legacyPluginSource(join(root, "packages", "plugin-clock", "src", "linked", "System.ts"), root)).toBeUndefined();
  });

  test("rejects a symlinked package folder that leaves the workspace", () => {
    const root = workspace();
    plugin(root, "base", { source: { "Other.ts": "export const other = true;\n" } });
    const outside = mkdtempSync(join(tmpdir(), "legacy-source-package-"));
    roots.push(outside);
    write(join(outside, "package.json"), JSON.stringify({ name: "@agent-harness/plugin-clock", version: "0.1.0" }));
    write(join(outside, "src", "System.ts"), "export default { name: \"clock\", apply() {} };\n");
    symlinkSync(outside, join(root, "plugins", "clock"), process.platform === "win32" ? "junction" : "dir");
    expect(legacyPluginSource(join(root, "packages", "plugin-clock", "src", "System.ts"), root)).toBeUndefined();
  });
});

describe("a booted kernel with a copied legacy row", () => {
  const cache = (root: string): string => join(root, "cache");

  test("uses an existing old source instead of the relocated package", async () => {
    const root = workspace();
    plugin(root, "clock", {
      source: { "System.ts": 'export default { name: "new-clock", apply() { (globalThis as Record<string, unknown>)["__legacy_source"] = "new"; } };\n' },
    });
    const oldFile = join(root, "packages", "plugin-clock", "src", "System.ts");
    write(oldFile, 'export default { name: "old-clock", apply() { (globalThis as Record<string, unknown>)["__legacy_source"] = "old"; } };\n');
    const kernel = await bootHarness({
      plugins: [{ id: "clock", module: "./packages/plugin-clock/src/System.ts" }],
      baseUrl: pathToFileURL(`${root}/`).href,
      reload: { cacheDir: cache(root) },
    });
    try {
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "clock")).toMatchObject({ status: "active", via: "reloader" });
      expect((globalThis as Record<string, unknown>)["__legacy_source"]).toBe("old");
    } finally {
      await kernel.dispose();
      delete (globalThis as Record<string, unknown>)["__legacy_source"];
    }
  }, 30_000);

  test("mounts the relocated source when the old file is missing, keeping the raw module and user trust", async () => {
    const root = workspace();
    plugin(root, "clock", {
      source: { "System.ts": 'export default { name: "new-clock", apply() { (globalThis as Record<string, unknown>)["__legacy_source"] = "new"; } };\n' },
    });
    const kernel = await bootHarness({
      plugins: [{ id: "clock", module: "./packages/plugin-clock/src/System.ts" }],
      baseUrl: pathToFileURL(`${root}/`).href,
      reload: { cacheDir: cache(root) },
    });
    try {
      const row = kernel.snapshot().plugins.find((plugin) => plugin.id === "clock");
      expect(row).toMatchObject({
        id: "clock",
        module: "./packages/plugin-clock/src/System.ts",
        status: "active",
        via: "reloader",
        trust: PluginTrust.User,
      });
      expect(pluginKind(row!.trust)).toBe(PluginKind.Community);
      expect((globalThis as Record<string, unknown>)["__legacy_source"]).toBe("new");
    } finally {
      await kernel.dispose();
      delete (globalThis as Record<string, unknown>)["__legacy_source"];
    }
  }, 30_000);

  test("fails a copied row whose relocated package has the wrong identity", async () => {
    const root = workspace();
    plugin(root, "clock", { name: "@agent-harness/plugin-other" });
    const kernel = await bootHarness({
      plugins: [{ id: "clock", module: "./packages/plugin-clock/src/System.ts" }],
      baseUrl: pathToFileURL(`${root}/`).href,
      reload: { cacheDir: cache(root) },
    });
    try {
      const row = kernel.snapshot().plugins.find((plugin) => plugin.id === "clock");
      expect(row?.status).toBe("failed");
      expect(row?.trust).toBe(PluginTrust.User);
    } finally {
      await kernel.dispose();
    }
  }, 30_000);

  test("preserves default-closed capability grants for a legacy row", async () => {
    const root = workspace();
    plugin(root, "tools", {
      source: {
        "Tools.ts": [
          'export default { name: "legacy-tools", inject: ["tools"], capabilities: ["contribute_tools"], apply(ctx: any) {',
          '  ctx.tools.register("legacy-echo", { name: "legacy-echo" }, ctx);',
          "} };",
          "",
        ].join("\n"),
      },
    });
    const row = { id: "tools", module: "./packages/plugin-tools/src/Tools.ts" };
    const denied = await bootHarness({
      plugins: [row],
      baseUrl: pathToFileURL(`${root}/`).href,
      reload: { cacheDir: cache(root) },
    });
    try {
      expect(denied.snapshot().registries.tools).toEqual([]);
      expect(denied.snapshot().plugins.find((plugin) => plugin.id === "tools")?.status).toBe("failed");
    } finally {
      await denied.dispose();
    }
    const allowed = await bootHarness({
      plugins: [row],
      allow: { tools: ["contribute_tools"] },
      baseUrl: pathToFileURL(`${root}/`).href,
      reload: { cacheDir: cache(root) },
    });
    try {
      expect(allowed.snapshot().registries.tools).toEqual([{ id: "legacy-echo", owner: "tools" }]);
      expect(allowed.snapshot().plugins.find((plugin) => plugin.id === "tools")).toMatchObject({ status: "active", trust: PluginTrust.User });
    } finally {
      await allowed.dispose();
    }
  }, 30_000);

  test("mounts the actual Clock System and Manual through copied old rows with user trust", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "legacy-clock-cache-"));
    roots.push(cacheDir);
    const kernel = await bootHarness({
      plugins: [{ id: "clock", module: "./packages/plugin-clock/src/System.ts" }],
      baseUrl: pathToFileURL(`${ROOT}/`).href,
      reload: { cacheDir },
    });
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.module, plugin.status, plugin.via, plugin.trust])).toEqual([
        ["clock", "./packages/plugin-clock/src/System.ts", "active", "reloader", PluginTrust.User],
      ]);
      expect(kernel.snapshot().services["clock"]).toBe("clock");
      await kernel.replace("clock", { module: "./packages/plugin-clock/src/Manual.ts", options: { start: "2031-05-06T07:08:09Z" } });
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.module, plugin.status, plugin.via, plugin.trust])).toEqual([
        ["clock", "./packages/plugin-clock/src/Manual.ts", "active", "reloader", PluginTrust.User],
      ]);
      expect(kernel.snapshot().services["clock"]).toBe("clock");
    } finally {
      await kernel.dispose();
    }
  }, 30_000);
});
