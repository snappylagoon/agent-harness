import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { bootHarness, definePlugin } from "@agent-harness/kernel";
import { docxExtractor } from "@agent-harness/plugin-extractors";
import { FileExtractionCode, FileExtractors } from "@agent-harness/sessions/files/Extractor";
import type { IFileExtractor } from "@agent-harness/sessions/files/Extractor";
import * as libsqlDriver from "storage-mikro-libsql";
import * as storagePlugin from "@agent-harness/plugin-storage/Storage";
import * as clock from "@agent-harness/plugin-clock/System";

import { DOCX, docx, para } from "../extractors/Fixtures";

// The options a bundled program (bun build --compile) passes instead of dynamic imports by name (docs/COMPILED_BUILD.md):
// they are exercised here without compiling.
const dirs: string[] = [];
const hosts: IHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file
    }
  }
});

describe("modules map", () => {
  test("a row whose module is in the map mounts it; the specifier is never resolved", async () => {
    let applied = 0;
    const kernel = await bootHarness({
      plugins: [{ id: "mine", module: "no-such-package/Plugin" }],
      modules: { "no-such-package/Plugin": { default: definePlugin({ name: "mine", apply: () => void applied++ }) } },
    });
    expect(applied).toBe(1);
    expect(kernel.snapshot().plugins.map((p) => `${p.id}:${p.status}`)).toEqual(["mine:active"]);
    await kernel.dispose();
  });

  test("a row not in the map still fails by name as before", async () => {
    const kernel = await bootHarness({ plugins: [{ id: "gone", module: "no-such-package/Plugin" }], modules: {} });
    expect(kernel.snapshot().plugins[0]?.status).toBe("failed");
    await kernel.dispose();
  });

  test("createHost passes it on, and the storage plugin takes its driver from it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "compiled-opts-"));
    dirs.push(dir);
    let opened = 0;
    const adapter = {
      databases: libsqlDriver.adapter.databases,
      open: (...args: Parameters<typeof libsqlDriver.adapter.open>) => (opened++, libsqlDriver.adapter.open(...args)),
    };
    const host = await createHost({
      plugins: [
        { id: "clock", module: "held:clock" },
        { id: "storage", module: "held:storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/a.db` } },
      ],
      modules: { "held:clock": clock, "held:storage": storagePlugin, "storage-mikro-libsql": { adapter } },
    });
    hosts.push(host);
    expect(opened).toBe(1);
  });
});

describe("worker location", () => {
  // The extractor's worker spec names a module that does not exist: only a lookup by name can run it.
  const lost: IFileExtractor = Object.create(docxExtractor, { worker: { value: { module: "file:///no/such/Docx.ts", export: "docxExtractor" } } });
  const input = { bytes: docx(para("hello")), mediaType: DOCX };
  const entry = pathToFileURL(join(import.meta.dir, "../../packages/plugin-extractors/src/Worker.ts"));

  test("workerUrl names an entry that finds the shipped extractor by name", async () => {
    const registry = new FileExtractors({ workerUrl: entry }).register(lost);
    expect((await registry.extract(input)).units[0]?.text).toContain("hello");
  });

  test("with the default worker the same extractor imports its module, which fails as a corrupt file", async () => {
    const registry = new FileExtractors().register(lost);
    await expect(registry.extract(input)).rejects.toMatchObject({ code: FileExtractionCode.Corrupt });
  });
});
