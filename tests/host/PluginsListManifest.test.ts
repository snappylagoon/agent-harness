import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PluginKind } from "@agent-harness/kernel";

import { cleanup, startServer } from "../api/Support";

// `plugins.list` rows carry the manifest facts and the kind (docs/PLUGIN_CAPABILITIES.md, "Plugin kind"): the host reads plugin.json, then
// package.json, then falls back to defaults; the kind comes from the trust tier only.

const KERNEL = resolve(import.meta.dir, "../../packages/kernel/src/index.ts").replaceAll("\\", "/");
const root = mkdtempSync(join(tmpdir(), "plm-"));

/** A tiny plugin folder: the given files and a module that does nothing. Returns the module path. */
function pluginFolder(name: string, files: Record<string, unknown>): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(folder, file), JSON.stringify(content));
  }
  const module = join(folder, "index.ts");
  writeFileSync(module, `import { definePlugin } from "${KERNEL}";\nexport default definePlugin({ name: "${name}", apply() {} });\n`);
  return module.replaceAll("\\", "/");
}

describe("plugins.list manifest facts and kind", () => {
  afterAll(cleanup);

  test.each([
    [
      "a plugin.json gives every field",
      "with-json",
      { "package.json": { name: "with-json", version: "1.0.0" }, "plugin.json": { id: "with-json", title: "With JSON", description: "Does one thing.", version: "1.0.0", category: "voice", author: "Ann", repo: "github:ann/with-json", experimental: true, capabilities: [] } },
      { title: "With JSON", description: "Does one thing.", category: "voice", author: "Ann", repo: "github:ann/with-json", experimental: true },
    ],
    [
      "a package.json alone gives the title and the description",
      "with-pkg",
      { "package.json": { name: "plugin-with-pkg", version: "2.0.0", description: "From the package." } },
      { title: "With Pkg", description: "From the package.", category: "other", author: null, repo: null, experimental: false },
    ],
    [
      "no manifest gives the defaults",
      "bare",
      {},
      { title: "bare", description: "", category: "other", author: null, repo: null, experimental: false },
    ],
  ])("%s", async (_name, id, files, expected) => {
    const running = await startServer();
    const module = pluginFolder(id, files);
    await running.host.kernel.mount({ id, module } as never);
    expect(running.host.listPlugins().items.find((item) => item.id === id)).toMatchObject({ ...expected, kind: PluginKind.Community });
  });

  test("a bundled plugin is core", async () => {
    const running = await startServer();
    expect(running.host.listPlugins().items.find((item) => item.id === "clock")).toMatchObject({ kind: PluginKind.Core, trust: "bundled" });
  });
});
