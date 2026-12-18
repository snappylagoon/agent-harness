import { describe, expect, test } from "bun:test";

import type { MikroPluginGrantsRepository } from "@agent-harness/storage/orm/mikro/repositories/PluginGrants";
import { fresh } from "../db/support";

// The plugin grants table (docs/PLUGIN_CAPABILITIES.md) on the store the tests run on: one behaviour each.

const grants = (): MikroPluginGrantsRepository => (fresh().uow as unknown as { pluginGrants: MikroPluginGrantsRepository }).pluginGrants;
const KEY = { plugin: "p1", bundleHash: "h1", capability: "cap_one" };

describe("plugin grants", () => {
  test("a grant is read back", async () => {
    const repo = grants();
    expect(await repo.getGrant("p1", "h1", KEY.capability)).toBeNull();
    const when = new Date(Date.UTC(2026, 11, 17));
    await repo.applyGrant({ ...KEY, next: { state: "granted", requestId: "r1", grantedBy: "ann", grantedAt: when, expiresAt: when } });
    expect(await repo.getGrant("p1", "h1", KEY.capability)).toMatchObject({ state: "granted", requestId: "r1", grantedBy: "ann" });
    expect((await repo.listGrants("p1")).length).toBe(1);
  });

  test("a write with another request id is stale and changes nothing", async () => {
    const cases: readonly [string, boolean, string][] = [["r0", false, "requested"], ["r1", true, "granted"]];
    for (const [expectRequestId, applied, state] of cases) {
      const repo = grants();
      await repo.applyGrant({ ...KEY, next: { state: "requested", requestId: "r1" } });
      expect(await repo.applyGrant({ ...KEY, next: { state: "granted", requestId: "r1", grantedBy: "ann", grantedAt: new Date(0) }, expectRequestId })).toEqual({ applied });
      expect((await repo.getGrant("p1", "h1", KEY.capability))?.state).toBe(applied ? state : "requested");
    }
  });

  test("a new bundle hash sees no grant of the old hash, and the old rows can be purged", async () => {
    const repo = grants();
    await repo.applyGrant({ ...KEY, next: { state: "denied", at: new Date(0) } });
    expect(await repo.getGrant("p1", "h2", KEY.capability)).toBeNull();
    expect(await repo.resetForNewHash("p1", "h2")).toEqual([]);
    expect(await repo.purgeOldHashes("p1", "h2")).toBe(1);
    expect(await repo.listGrants("p1")).toEqual([]);
  });
});
