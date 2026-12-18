import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";

import { PluginTrust, SAFE_MODE_ENV, bootHarness, safeModeFromEnv } from "@agent-harness/kernel";
import type { IGrantSource } from "@agent-harness/kernel";

// Safe mode (docs/PLUGIN_CAPABILITIES.md): only bundled rows mount; every other row is recorded as failed with the reason.

const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const plugin = { name: "idle", apply(): void {} };
const trustFrom = (tier: PluginTrust | undefined): IGrantSource => ({ get: () => null, trust: () => tier });

const cases: { trust: PluginTrust | undefined; mounted: boolean }[] = [
  { trust: PluginTrust.Bundled, mounted: true },
  { trust: PluginTrust.User, mounted: false },
  { trust: PluginTrust.Marketplace, mounted: false },
  { trust: PluginTrust.SelfEdited, mounted: false },
];

describe("safe mode mounts bundled plugins only", () => {
  for (const { trust, mounted } of cases) {
    test(`${trust} is ${mounted ? "mounted" : "refused"}`, async () => {
      const kernel = await bootHarness({ plugins: [{ id: "p", module: "cordis:idle" }], baseUrl, builtins: { idle: plugin }, grants: trustFrom(trust), safeMode: true });
      const row = kernel.snapshot().plugins[0];
      expect(kernel.safeMode()).toBe(true);
      expect(row?.status).toBe(mounted ? "active" : "failed");
      expect(row?.error ?? "").toContain(mounted ? "" : "safe mode");
      await kernel.dispose();
    });
  }

  test("without safe mode a non-bundled row mounts", async () => {
    const kernel = await bootHarness({ plugins: [{ id: "p", module: "cordis:idle" }], baseUrl, builtins: { idle: plugin }, grants: trustFrom(PluginTrust.User), safeMode: false });
    expect(kernel.safeMode()).toBe(false);
    expect(kernel.snapshot().plugins[0]?.status).toBe("active");
    await kernel.dispose();
  });

  test("sync obeys it: a new non-bundled row is refused, a bundled one mounts", async () => {
    const kernel = await bootHarness({ plugins: [], baseUrl, builtins: { idle: plugin }, grants: { get: () => null, trust: (id) => (id === "b" ? PluginTrust.Bundled : PluginTrust.User) }, safeMode: true });
    await kernel.sync([
      { id: "b", module: "cordis:idle" },
      { id: "u", module: "cordis:idle" },
    ]);
    expect(kernel.snapshot().plugins.map((row) => [row.id, row.status])).toEqual([
      ["b", "active"],
      ["u", "failed"],
    ]);
    await kernel.dispose();
  });
});

describe("the environment", () => {
  test("only the value 1 asks for safe mode", () => {
    expect(safeModeFromEnv({ [SAFE_MODE_ENV]: "1" })).toBe(true);
    expect(safeModeFromEnv({ [SAFE_MODE_ENV]: "0" })).toBe(false);
    expect(safeModeFromEnv({})).toBe(false);
  });
});
