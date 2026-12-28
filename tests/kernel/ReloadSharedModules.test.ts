import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { buildPlugin } from "@agent-harness/kernel/reload/index";

const project = mkdtempSync(join(tmpdir(), "reload-shared-modules-"));
const source = join(project, "src");
const cacheDir = join(project, "cache");
mkdirSync(source, { recursive: true });

afterAll(() => rmSync(project, { recursive: true, force: true }));

describe("a bundled plugin's relative imports", () => {
  test("share an already-loaded module's identity instead of bundling a second copy", async () => {
    const shared = join(source, "Shared.ts");
    const entry = join(source, "Entry.ts");
    writeFileSync(shared, 'let value = "unconfigured";\nexport function configure(next: string) { value = next; }\nexport function read() { return value; }\n');
    writeFileSync(entry, 'import { read } from "./Shared";\nexport const seen = read();\nexport default { name: "probe", apply() {} };\n');
    const host = (await import(pathToFileURL(shared).href)) as { configure(next: string): void };
    host.configure("host");
    const first = await buildPlugin({ id: "probe", entry, cacheDir, external: [] });
    expect(first.exports.seen).toBe("host");
    writeFileSync(entry, 'import { read } from "./Shared";\nexport const seen = read() + "!";\nexport default { name: "probe", apply() {} };\n');
    const reloaded = await buildPlugin({ id: "probe", entry, cacheDir, external: [] });
    expect(reloaded.exports.seen).toBe("host!");
  });

  test("keep unloaded local dependencies bundled so edits reload fresh", async () => {
    const local = join(source, "Local.ts");
    const entry = join(source, "LocalPlugin.ts");
    writeFileSync(local, 'export const note = "one";\n');
    writeFileSync(entry, 'import { note } from "./Local";\nexport const seen = note;\nexport default { name: "local", apply() {} };\n');
    const first = await buildPlugin({ id: "local", entry, cacheDir, external: [] });
    expect(first.exports.seen).toBe("one");
    writeFileSync(local, 'export const note = "two";\n');
    const reloaded = await buildPlugin({ id: "local", entry, cacheDir, external: [] });
    expect(reloaded.exports.seen).toBe("two");
    expect(reloaded.hash).not.toBe(first.hash);
  });
});
