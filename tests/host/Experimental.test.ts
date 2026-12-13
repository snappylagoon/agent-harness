import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { EXPERIMENTAL_PLUGINS } from "@agent-harness/host/Doctor";
import { parsePluginsYaml } from "@agent-harness/kernel";

// The experimental plugins stay out of the default plugins files, and the opt-in file still boots (docs/EXPERIMENTAL.md).
const config = join(import.meta.dir, "..", "..", "config");
const rowsOf = (name: string) => parsePluginsYaml(readFileSync(join(config, name), "utf8"), name).plugins;
const work = mkdtempSync(join(tmpdir(), "experimental-"));

afterAll(() => {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

test.each(["plugins.yaml", "plugins.consumer.yaml"])("%s mounts no experimental plugin", (name) => {
  const mounted = rowsOf(name).filter((row) => EXPERIMENTAL_PLUGINS.some((item) => item.entry.test(row.module)));
  expect(mounted).toEqual([]);
});

test("plugins.experimental.yaml names exactly the experimental plugins, and beside the consumer set it boots with a warning for each", async () => {
  const experimental = rowsOf("plugins.experimental.yaml");
  expect(experimental.every((row) => EXPERIMENTAL_PLUGINS.some((item) => item.entry.test(row.module)))).toBe(true);
  expect(experimental).toHaveLength(EXPERIMENTAL_PLUGINS.length);

  const consumer = rowsOf("plugins.consumer.yaml").map((row) =>
    row.id === "storage" ? { ...row, options: { url: `libsql:${work.replaceAll("\\", "/")}/experimental.db` } } : row,
  );
  const host = await createHost({ plugins: [...consumer, ...experimental], baseUrl: import.meta.url, agent: { model: "fake:scripted" }, polling: { heartbeatSeconds: 0 } });
  try {
    const env = await host.env();
    expect([env.harnesses.has("pi"), env.harnesses.has("codex")]).toEqual([true, true]);
    const report = await host.doctor();
    expect(report.missing).toEqual([]);
    expect(report.warnings.filter((line) => line.includes("is experimental"))).toHaveLength(experimental.length);
  } finally {
    await host.dispose();
  }
});
