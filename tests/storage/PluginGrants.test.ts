import { describe, expect, test } from "bun:test";

import type { MikroPluginGrantsRepository, PluginGrantRecord } from "@agent-harness/storage/orm/mikro/repositories/PluginGrants";
import { fresh } from "../db/support";

// The plugin grants table (docs/PLUGIN_CAPABILITIES.md) on the store the tests run on: one behaviour each.

const grants = (): MikroPluginGrantsRepository => (fresh().uow as unknown as { pluginGrants: MikroPluginGrantsRepository }).pluginGrants;
const record = (state: string, requestId: string | null): PluginGrantRecord => ({ state, requestId, grantedBy: null, grantedAt: null, expiresAt: null, textHash: null });
const KEY = { plugin: "p1", bundleHash: "h1", capability: "cap_one" };

describe("plugin grants", () => {
  test("a grant is read back", async () => {
    const repo = grants();
    expect(await repo.getGrant("p1", "h1", KEY.capability)).toBeNull();
    const when = new Date(Date.UTC(2026, 11, 17));
    await repo.applyGrant({ ...KEY, next: { ...record("granted", "r1"), grantedBy: "ann", grantedAt: when, expiresAt: when, textHash: "t" } });
    expect(await repo.getGrant("p1", "h1", KEY.capability)).toMatchObject({ state: "granted", requestId: "r1", grantedBy: "ann", textHash: "t" });
    expect((await repo.listGrants("p1")).length).toBe(1);
  });

  test("a write with another request id is stale and changes nothing", async () => {
    const cases: readonly [string, boolean, string][] = [["r0", false, "requested"], ["r1", true, "granted"]];
    for (const [expectRequestId, applied, state] of cases) {
      const repo = grants();
      await repo.applyGrant({ ...KEY, next: record("requested", "r1") });
      expect(await repo.applyGrant({ ...KEY, next: record("granted", "r1"), expectRequestId })).toEqual({ applied });
      expect((await repo.getGrant("p1", "h1", KEY.capability))?.state).toBe(applied ? state : "requested");
    }
  });

  test("a new bundle hash sees no grant of the old hash, and the old rows can be purged", async () => {
    const repo = grants();
    await repo.applyGrant({ ...KEY, next: record("granted", null) });
    expect(await repo.getGrant("p1", "h2", KEY.capability)).toBeNull();
    expect(await repo.resetForNewHash("p1", "h2")).toEqual([]);
    expect(await repo.purgeOldHashes("p1", "h2")).toBe(1);
    expect(await repo.listGrants("p1")).toEqual([]);
  });
});
