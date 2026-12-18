import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { bootHarness } from "@agent-harness/kernel";

// A new bundle hash tells the grant source once (`code_changed`); the same hash does not.

const project = mkdtempSync(join(tmpdir(), "kernel-hash-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));

test("codeChanged fires once for a new hash and not for the same hash", async () => {
  const file = join(project, "plugin.ts");
  const source = (marker: string): string => `export default { name: "h", apply() { Reflect.set(globalThis, "capMark", "${marker}"); } };\n`;
  writeFileSync(file, source("one"));
  const changed: string[] = [];
  const kernel = await bootHarness({
    plugins: [{ id: "h", module: "./plugin.ts" }],
    baseUrl: pathToFileURL(`${project}/`).href,
    reload: { cacheDir: join(project, "cache") },
    grants: { get: () => null, codeChanged: (id, hash) => changed.push(`${id}:${hash}`) },
  });
  const first = kernel.snapshot().plugins[0]?.bundle;
  expect(first).toBeDefined();
  await kernel.reload("h");
  expect(changed).toEqual([]);
  writeFileSync(file, source("two"));
  await kernel.reload("h");
  const second = kernel.snapshot().plugins[0]?.bundle;
  expect(second).not.toBe(first);
  expect(changed).toEqual([`h:${second}`]);
  await kernel.reload("h");
  expect(changed).toHaveLength(1);
  await kernel.dispose();
}, 60_000);
