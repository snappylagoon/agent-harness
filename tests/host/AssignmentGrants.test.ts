import { expect, test } from "bun:test";
import { GrantExpiry, GrantStatus, PluginCapability, PluginTrust, effectiveSetOf } from "@agent-harness/kernel";
import { PluginGrants } from "@agent-harness/host/PluginGrants";
import type { IGrantStore } from "@agent-harness/host/PluginGrants";
import type { PluginGrantRow } from "@agent-harness/storage";

const oldName = PluginCapability.DelegateOptions;
const newName = PluginCapability.AssignmentOptions;

// A single persisted grant with compare-and-set semantics; no shared database.
function world(initial: string) {
  let saved: PluginGrantRow | undefined;
  const plugin = { id: "p", capabilities: [initial], trust: PluginTrust.User, bundle: "same-bundle" };
  const store: IGrantStore = {
    async listGrants() { return saved === undefined ? [] : [saved]; },
    async applyGrant(input) {
      if (input.expectRequestId !== undefined && (saved?.requestId ?? null) !== input.expectRequestId) return { applied: false };
      const next = input.next;
      saved = {
        tenant: "t", pluginId: input.plugin, bundleHash: input.bundleHash, capability: input.capability,
        state: next.state, requestId: null, grantedBy: null, grantedAt: null, expiresAt: null, textHash: null,
        ...("at" in next ? { grantedAt: next.at } : next), updatedAt: new Date(0),
      };
      return { applied: true };
    },
    async purgeOldHashes() { return 0; },
  };
  const open = () => new PluginGrants({ plugins: () => [plugin], withStore: async (work) => work(store), now: () => 1_000 });
  return { plugin, open, saved: () => saved };
}

test.each([[oldName, newName], [newName, oldName]])("grant %s survives declaration %s and replay", async (before, after) => {
  const { plugin, open, saved } = world(before!);
  const grants = open();
  await grants.approve("p", before!, { grantedBy: "person", expiry: GrantExpiry.None });
  plugin.capabilities = [after!];
  grants.reconcile("p");
  await grants.flush();
  const replay = open();
  await replay.hydrate();
  expect(replay.rowsOf("p")[0]?.state).toBe(GrantStatus.Granted);
  expect(saved()?.capability).toBe(oldName);
  expect(effectiveSetOf({ pluginId: "p", plugin, trust: plugin.trust, bundleHash: plugin.bundle, grants: replay })).toEqual([newName]);
  await replay.revoke("p", before!);
  expect(replay.get("p", plugin.bundle, after!)?.status).toBe(GrantStatus.Revoked);
});

test("duplicate alias approvals share a request and do not write again", async () => {
  const { open } = world(newName);
  const grants = open();
  const first = await grants.approve("p", oldName, { grantedBy: "person" });
  const duplicate = await grants.approve("p", newName, { grantedBy: "person" });
  expect(first.changed).toBe(true);
  expect(duplicate.changed).toBe(false);
  expect(duplicate.state).toBe(first.state);
});
