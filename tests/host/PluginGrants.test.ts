import { afterAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { GrantStatus, PluginCapability, PluginTrust } from "@agent-harness/kernel";
import { PluginCapabilityState, PluginGrants, confirmStep } from "@agent-harness/host/PluginGrants";
import type { IGrantStore } from "@agent-harness/host/PluginGrants";
import type { PluginGrantRecord, PluginGrantRow } from "@agent-harness/storage";

import { call, cleanup, startServer } from "../api/Support";

// The host grant service (docs/PLUGIN_CAPABILITIES.md, "Grants"): default closed, refusals by tier, a new bundle hash, a stale event,
// the second confirmation, and what `plugins.list` shows. The service runs on a small in-memory store; the list runs on a real host.

const Tools = PluginCapability.ContributeTools;
const Seam = `${PluginCapability.ReplaceSeam}:storage`;
const NetworkWire = `${PluginCapability.Network}:example.com`;

type Mounted = { id: string; capabilities: string[]; trust: PluginTrust; bundle?: string };

/** An in-memory `plugin_grants`, with the same stale-request rule as the repository. */
function memoryStore(): IGrantStore & { rows: Map<string, PluginGrantRow> } {
  const rows = new Map<string, PluginGrantRow>();
  const keyOf = (plugin: string, hash: string, wire: string): string => [plugin, hash, wire].join("|");
  return {
    rows,
    async listGrants(plugin) {
      return [...rows.values()].filter((row) => row.pluginId === plugin);
    },
    async applyGrant(input) {
      const key = keyOf(input.plugin, input.bundleHash, input.capability);
      const stored = rows.get(key);
      if (input.expectRequestId !== undefined && (stored?.requestId ?? null) !== input.expectRequestId) {
        return { applied: false };
      }
      const next: PluginGrantRecord = input.next;
      const columns = { requestId: null, grantedBy: null, grantedAt: null, expiresAt: null, textHash: null, ...("at" in next ? { grantedAt: next.at } : next) };
      rows.set(key, { ...columns, state: next.state, tenant: "t", pluginId: input.plugin, bundleHash: input.bundleHash, capability: input.capability, updatedAt: new Date(0) });
      return { applied: true };
    },
    async purgeOldHashes(plugin, keep) {
      let gone = 0;
      for (const [key, row] of [...rows]) {
        if (row.pluginId === plugin && row.bundleHash !== keep) {
          rows.delete(key);
          gone += 1;
        }
      }
      return gone;
    },
  };
}

function world(plugins: Mounted[], allow: Record<string, string[]> = {}) {
  const store = memoryStore();
  const clock = { now: 1_000 };
  const grants = new PluginGrants({ withStore: async (work) => await work(store), plugins: () => plugins, now: () => clock.now, allow });
  return { grants, store, clock, plugins };
}

const user = (capabilities: string[], bundle = "h1"): Mounted => ({ id: "p", capabilities, trust: PluginTrust.User, bundle });
const stateOf = (grants: PluginGrants, wire: string): string | undefined => grants.rowsOf("p").find((row) => row.capability === wire)?.state;

describe("refusals by tier", () => {
  const cases: readonly { trust: PluginTrust; wire: string; refused: boolean }[] = [
    { trust: PluginTrust.User, wire: Tools, refused: false },
    { trust: PluginTrust.User, wire: NetworkWire, refused: false },
    { trust: PluginTrust.Marketplace, wire: Tools, refused: false },
    { trust: PluginTrust.Marketplace, wire: NetworkWire, refused: true },
    { trust: PluginTrust.Marketplace, wire: `${PluginCapability.Fs}:/work:read`, refused: true },
    { trust: PluginTrust.Marketplace, wire: `${PluginCapability.Native}:shell`, refused: true },
    { trust: PluginTrust.SelfEdited, wire: NetworkWire, refused: true },
    { trust: PluginTrust.SelfEdited, wire: Seam, refused: true },
    { trust: PluginTrust.SelfEdited, wire: Tools, refused: false },
  ];
  test.each(cases)("$trust asks $wire: refused is $refused", async ({ trust, wire, refused }) => {
    const { grants } = world([{ id: "p", capabilities: [wire], trust, bundle: "h1" }]);
    expect(stateOf(grants, wire)).toBe(refused ? PluginCapabilityState.Refused : PluginCapabilityState.Requested);
    if (refused) {
      await expect(grants.approve("p", wire, { grantedBy: "ann" })).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
      expect(grants.get("p", "h1", wire)).toBeNull();
    } else {
      const outcome = await grants.approve("p", wire, { grantedBy: "ann", confirmationId: "c1" });
      expect(outcome.state?.status === GrantStatus.Granted || outcome.needsSecond).toBe(true);
    }
  });
});

describe("default closed", () => {
  test("a plugin with no grant holds nothing; an approval opens it; the record is stored", async () => {
    const { grants, store } = world([user([Tools])]);
    expect(grants.get("p", "h1", Tools)?.status).toBe(GrantStatus.Requested);
    await grants.approve("p", Tools, { grantedBy: "ann" });
    expect(grants.get("p", "h1", Tools)?.status).toBe(GrantStatus.Granted);
    expect([...store.rows.values()][0]).toMatchObject({ state: GrantStatus.Granted, grantedBy: "ann" });
  });

  test("a bundled plugin is granted by the host with no expiry", () => {
    const { grants } = world([{ id: "p", capabilities: [Tools], trust: PluginTrust.Bundled }]);
    expect(grants.get("p", "", Tools)).toMatchObject({ status: GrantStatus.Granted, grantedBy: "bundled", expiresAt: null });
  });

  test("a grant ends at its expiry and is not in force after it", async () => {
    const { grants, clock } = world([user([Tools])]);
    await grants.approve("p", Tools, { grantedBy: "ann" });
    clock.now += 31 * 86_400_000;
    expect(grants.get("p", "h1", Tools)?.status).toBe(GrantStatus.Expired);
  });
});

describe("a new bundle hash", () => {
  test("returns a granted capability to requested; a bundled one stays granted", async () => {
    const { grants, plugins } = world([user([Tools])]);
    await grants.approve("p", Tools, { grantedBy: "ann" });
    plugins[0] = user([Tools], "h2");
    grants.codeChanged("p", "h2");
    expect(grants.get("p", "h2", Tools)?.status).toBe(GrantStatus.Requested);
    const bundled = world([{ id: "b", capabilities: [Tools], trust: PluginTrust.Bundled, bundle: "h1" }]);
    bundled.grants.get("b", "h1", Tools);
    bundled.plugins[0] = { id: "b", capabilities: [Tools], trust: PluginTrust.Bundled, bundle: "h2" };
    bundled.grants.codeChanged("b", "h2");
    expect(bundled.grants.get("b", "h2", Tools)?.status).toBe(GrantStatus.Granted);
  });
});

describe("stale events", () => {
  test("an approval of a superseded request changes nothing", async () => {
    const { grants, store } = world([user([Tools])]);
    const first = grants.get("p", "h1", Tools);
    await grants.deny("p", Tools);
    await grants.request("p", Tools);
    const second = grants.get("p", "h1", Tools);
    expect(second).not.toEqual(first);
    // the stored row holds the new request: a write that expects the old one is not applied
    const stale = await store.applyGrant({ plugin: "p", bundleHash: "h1", capability: Tools, next: { state: GrantStatus.Granted, requestId: "old", grantedBy: "x", grantedAt: new Date(0) }, expectRequestId: first && "requestId" in first ? first.requestId : null });
    expect(stale.applied).toBe(false);
    expect(grants.get("p", "h1", Tools)?.status).toBe(GrantStatus.Requested);
  });

  test("approving twice, or revoking a capability that is not granted, is a no-op", async () => {
    const { grants } = world([user([Tools])]);
    expect((await grants.revoke("p", Tools)).changed).toBe(false);
    expect((await grants.approve("p", Tools, { grantedBy: "ann" })).changed).toBe(true);
    expect((await grants.approve("p", Tools, { grantedBy: "bob" })).changed).toBe(false);
    expect(grants.get("p", "h1", Tools)).toMatchObject({ grantedBy: "ann" });
  });
});

describe("second confirmation", () => {
  const steps: readonly { name: string; needs: boolean; first: string | null; id: string; done: boolean; held: string | null }[] = [
    { name: "one approval is enough when none is needed", needs: false, first: null, id: "a", done: true, held: null },
    { name: "the first approval is held", needs: true, first: null, id: "a", done: false, held: "a" },
    { name: "the same confirmation twice is not a second one", needs: true, first: "a", id: "a", done: false, held: "a" },
    { name: "another confirmation completes it", needs: true, first: "a", id: "b", done: true, held: null },
  ];
  test.each(steps)("$name", ({ needs, first, id, done, held }) => {
    expect(confirmStep(needs, first, id)).toEqual({ done, first: needs ? held : first });
  });

  test("a replace_seam grant needs two approvals with two confirmation ids", async () => {
    const { grants } = world([user([Seam])]);
    await expect(grants.approve("p", Seam, { grantedBy: "ann" })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    expect(await grants.approve("p", Seam, { grantedBy: "ann", confirmationId: "c1" })).toMatchObject({ changed: false, needsSecond: true });
    expect(grants.rowsOf("p")[0]).toMatchObject({ state: GrantStatus.Requested, needsSecond: true });
    expect((await grants.approve("p", Seam, { grantedBy: "ann", confirmationId: "c1" })).changed).toBe(false);
    expect((await grants.approve("p", Seam, { grantedBy: "ann", confirmationId: "c2" })).state?.status).toBe(GrantStatus.Granted);
  });
});

describe("hydrate and the operator allow list", () => {
  test("stored grants are read back, and a capability no longer declared is revoked", async () => {
    const first = world([user([Tools, "hooks_observe"])]);
    await first.grants.approve("p", Tools, { grantedBy: "ann" });
    await first.grants.approve("p", "hooks_observe", { grantedBy: "ann" });
    const again = new PluginGrants({ withStore: async (work) => await work(first.store), plugins: () => [user([Tools])], now: () => 1_000 });
    expect(await again.hydrate()).toEqual(["p"]);
    expect(again.get("p", "h1", Tools)?.status).toBe(GrantStatus.Granted);
    expect(again.get("p", "h1", "hooks_observe")?.status).toBe(GrantStatus.Revoked);
  });

  test("an operator allow entry reads as granted in the list", () => {
    const { grants } = world([user([Tools])], { p: [Tools] });
    expect(stateOf(grants, Tools)).toBe(PluginCapabilityState.Granted);
  });
});

describe("plugins.list on a real host", () => {
  afterAll(cleanup);
  test("shows trust, what is declared, what is granted and the enforced flag; a person approves, an agent cannot", async () => {
    const running = await startServer();
    await running.host.kernel.mount({ id: "capdecl", module: resolve(import.meta.dir, "fixtures/CapDecl.ts").replaceAll("\\", "/") } as never);
    const listed = () => running.host.listPlugins().items.find((item) => item.id === "capdecl");
    expect(listed()).toMatchObject({
      trust: PluginTrust.User,
      capabilities: [
        { capability: Tools, state: "requested", enforced: true },
        { capability: NetworkWire, state: "requested", enforced: false },
      ],
    });
    const person = { id: "ann", name: null, kind: "user" } as const;
    await running.host.approvePluginGrant({ caller: person, id: "capdecl", capability: Tools });
    expect(listed()?.capabilities.map((row) => row.state)).toEqual(["granted", "requested"]);
    const agent = { id: "agent", name: null, kind: "service" } as const;
    await expect(running.host.revokePluginGrant({ caller: agent, id: "capdecl", capability: Tools })).rejects.toMatchObject({ code: AiErrorCode.ForbiddenScope });
    expect(listed()?.capabilities[0]?.state).toBe("granted");
    const mounted = (await call(running, "GET", `${HARNESS_PREFIX}/plugins`)).json.data.items.find((item: { id: string }) => item.id === "capdecl");
    expect(mounted.capabilities[1]).toMatchObject({ capability: NetworkWire, enforced: false });
  }, 60_000);
});
