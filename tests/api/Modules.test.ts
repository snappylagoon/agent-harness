import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUNDLED_MODULES, bundledOptions, isCompiled } from "@agent-harness/api/Modules";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { LOCAL_MODULES } from "@agent-harness/api/LocalModules";

type Row = { readonly id: string; readonly module: string };
const yamlRows = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../config/plugins.consumer.yaml"), "utf8")) as { plugins: Row[] }).plugins;

describe("the module map of a compiled program", () => {
  test.each([["AgentTalk", "agent-talk"], ["Assignments", "tools-assignments"]])("bundles %s under its preferred name", (path, name) => {
    expect(BUNDLED_MODULES[`@agent-harness/plugin-tools/${path}`]).toMatchObject({ default: { name } });
  });

  test("holds no local module in a clean checkout (the bundler hook fills them from local/)", () => {
    expect(Object.keys(LOCAL_MODULES)).toEqual([]);
  });

  test("holds every module of config/plugins.consumer.yaml, and the libSQL driver", () => {
    expect(yamlRows.map((row) => row.module).filter((module) => BUNDLED_MODULES[module] === undefined)).toEqual([]);
    expect(Object.keys(BUNDLED_MODULES)).toContain("storage-mikro-libsql");
  });

  test("holds every seam the host mounts by name (a missing one made dictation fail in the packaged app only: the dynamic import works from the sources)", () => {
    const host = readFileSync(join(import.meta.dir, "../../packages/host/src/Host.ts"), "utf8");
    const seams = [...host.matchAll(/this\.seam\("\w+", "(\w+)"/g)].map((match) => match[1]!).filter((name) => name !== "Auth");
    expect(seams.length).toBeGreaterThan(5);
    expect(seams.filter((name) => BUNDLED_MODULES[`@agent-harness/plugin-seams/${name}`] === undefined)).toEqual([]);
  });

  test("holds every mountable seam entry the shipped manifest declares, and the auth and secrets modules the host mounts by name", () => {
    const seamRoot = join(import.meta.dir, "../../plugins/seams");
    const seamPackage = JSON.parse(readFileSync(join(seamRoot, "package.json"), "utf8")) as { exports: Record<string, unknown> };
    const seamManifest = JSON.parse(readFileSync(join(seamRoot, "plugin.json"), "utf8")) as { entries: Record<string, unknown> };
    const mountable = Object.keys(seamManifest.entries);
    const publicExports = Object.keys(seamPackage.exports).filter((key) => key.startsWith("./") && !key.includes("*")).map((key) => key.slice(2));
    expect(mountable.length).toBeGreaterThan(5);
    expect(mountable.filter((entry) => !publicExports.includes(entry))).toEqual([]);
    const seamModules = mountable.map((entry) => `@agent-harness/plugin-seams/${entry}`);
    expect([...seamModules, "@agent-harness/plugin-auth/Auth", "@agent-harness/plugin-secrets"].filter((module) => BUNDLED_MODULES[module] === undefined)).toEqual([]);
    const host = readFileSync(join(import.meta.dir, "../../packages/host/src/Host.ts"), "utf8");
    expect(host).toContain('const AUTH_PLUGINS = "@agent-harness/plugin-auth";');
    expect([...host.matchAll(/this\.seam\("\w+", "(@[^"]+)"/g)].map((match) => match[1]!).filter((module) => BUNDLED_MODULES[module] === undefined)).toEqual([]);
  });

  test("holds every module of apps/agent-harness-api/resources/plugins.desktop.yaml too (the desktop app's engine: the catalogue and Bedrock)", () => {
    const desktop = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../apps/agent-harness-api/resources/plugins.desktop.yaml"), "utf8")) as { plugins: Row[] }).plugins;
    expect(desktop.map((row) => row.module).filter((module) => BUNDLED_MODULES[module] === undefined)).toEqual([]);
  });

  test.each([
    ["ui-user", "@agent-harness/plugin-ui/Directory", { create: true, watch: true }],
    ["ui-plugins", "@agent-harness/plugin-ui/Plugins", { create: true, watch: true }],
    ["ui-tools", "@agent-harness/plugin-ui/Tools", undefined],
    ["script-tools", "@agent-harness/plugin-script-tools/Tools", { userDir: "./tools", trustFile: "./tool-trust.json", dataDir: "./tool-runs" }],
  ])("the desktop engine mounts the row %s", (id, module, options) => {
    const desktop = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../apps/agent-harness-api/resources/plugins.desktop.yaml"), "utf8")) as { plugins: (Row & { options?: unknown })[] }).plugins;
    const row = desktop.find((r) => r.id === id);
    expect(row?.module).toBe(module);
    expect(row?.options).toEqual(options);
  });

  test("the desktop engine mounts the MCP servers plugin, before the bundles that hand it their servers (without it the settings tab says MCP is not set up)", () => {
    const desktop = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../apps/agent-harness-api/resources/plugins.desktop.yaml"), "utf8")) as { plugins: Row[] }).plugins;
    const at = (module: string): number => desktop.findIndex((row) => row.module === module);
    expect(at("@agent-harness/plugin-mcp/Servers")).toBeGreaterThan(-1);
    expect(at("@agent-harness/plugin-mcp/Servers")).toBeLessThan(at("@agent-harness/plugin-marketplace/Bundles"));
  });

  test("the sidecar's own rows are the file's rows (same ids and modules)", () => {
    expect(consumerRows(mkdtempSync(join(tmpdir(), "modules-"))).map((row) => `${row["id"]} ${row["module"]}`)).toEqual(yamlRows.map((row) => `${row.id} ${row.module}`));
  });

  test("from the sources it adds the map and leaves the extractors to the host", () => {
    expect(isCompiled()).toBe(false);
    expect(bundledOptions()).toEqual({ modules: BUNDLED_MODULES });
  });
});

describe("the host's extractors option as a row", () => {
  test("`{ defaults: true, workerUrl }` mounts the shipped set (an instance cannot travel through the kernel's options)", async () => {
    const { createHost } = await import("@agent-harness/host");
    const host = await createHost({
      plugins: consumerRows(mkdtempSync(join(tmpdir(), "modules-"))) as never,
      modules: BUNDLED_MODULES,
      extractors: { defaults: true, workerUrl: new URL("file:///not-used/Worker.ts").href },
    });
    try {
      expect(host.describe().extractors).toBe("default");
    } finally {
      await host.dispose();
    }
  });
});
