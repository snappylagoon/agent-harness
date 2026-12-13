import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { bootHarness } from "@agent-harness/kernel";

// A plugin row names a module by package specifier. When the package does not export that path, the row fails and the error names
// the package and the export; it must not fall back to a plain import that skips the reloader.

const project = mkdtempSync(join(tmpdir(), "missing-export-"));
const pkg = join(project, "node_modules", "plugin-pack");
mkdirSync(join(pkg, "src"), { recursive: true });
writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "plugin-pack", type: "module", exports: { "./Public": "./src/Public.ts" } }));
for (const name of ["Public", "Hidden"]) {
  writeFileSync(join(pkg, "src", `${name}.ts`), `export default { name: "${name}", apply() {} };\n`);
}

afterAll(() => rmSync(project, { recursive: true, force: true }));

async function statusOf(module: string) {
  const kernel = await bootHarness({ plugins: [{ id: "row", module }], baseUrl: pathToFileURL(`${project}/`).href });
  try {
    return kernel.snapshot().plugins.find((plugin) => plugin.id === "row");
  } finally {
    await kernel.dispose();
  }
}

describe("a plugin row naming a path the package does not export", () => {
  test("an exported path mounts, through the reloader", async () => {
    expect(await statusOf("plugin-pack/Public")).toMatchObject({ status: "active", via: "reloader" });
  });

  test("a path the exports map does not give fails, naming the package and the export", async () => {
    const row = await statusOf("plugin-pack/Hidden");
    expect(row?.status).toBe("failed");
    expect(row?.error).toContain('package "plugin-pack" does not export "./Hidden"');
  });
});
