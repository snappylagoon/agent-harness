import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { PluginAuditKind } from "@agent-harness/event-bus";
import type { PluginAuditPayload } from "@agent-harness/event-bus";
import { PluginCapability, PluginTrust } from "@agent-harness/kernel";
import { PluginAudit } from "@agent-harness/host/PluginAudit";
import { PluginGrants } from "@agent-harness/host/PluginGrants";
import type { IGrantStore } from "@agent-harness/host/PluginGrants";

// The plugin audit trail (docs/PLUGIN_CAPABILITIES.md, "Audit"): each grant change publishes one `plugin.audit` fact after its write;
// a refused use is recorded; a write that did not commit records nothing; the writer has no update or delete.

const Tools = PluginCapability.ContributeTools;
const plugin = { id: "p", capabilities: [Tools], trust: PluginTrust.User, bundle: "h1" };

function world(options: { failWrites?: boolean } = {}) {
  const published: PluginAuditPayload[] = [];
  const audit = new PluginAudit({ publish: async (data) => void published.push(data), now: () => 5, plugins: () => [plugin] });
  const store: IGrantStore = {
    async listGrants() {
      return [];
    },
    async applyGrant() {
      if (options.failWrites === true) {
        throw new Error("rolled back");
      }
      return { applied: true };
    },
    async purgeOldHashes() {
      return 0;
    },
  };
  const grants = new PluginGrants({ withStore: async (work) => await work(store), plugins: () => [plugin], now: () => 5, audit });
  return { grants, audit, published };
}

describe("a grant change publishes one fact", () => {
  const table: readonly { name: string; act: (grants: PluginGrants) => Promise<unknown>; actor: string }[] = [
    { name: "approve", act: (grants) => grants.approve("p", Tools, { grantedBy: "ann" }), actor: "ann" },
    { name: "deny", act: (grants) => grants.deny("p", Tools, "bob"), actor: "bob" },
  ];
  test.each(table)("$name by $actor", async ({ act, actor }) => {
    const { grants, audit, published } = world();
    grants.get("p", "h1", Tools); // the declared event: requested
    await grants.flush();
    await audit.flush();
    published.length = 0;
    await act(grants);
    await audit.flush();
    expect(published).toEqual([expect.objectContaining({ kind: PluginAuditKind.GrantTransition, plugin: "p", capability: Tools, tier: PluginTrust.User, code_hash: "h1", actor, at: 5 })]);
    expect(published[0]?.before_hash).not.toBe(published[0]?.after_hash);
  });

  test("revoke of a granted capability", async () => {
    const { grants, audit, published } = world();
    await grants.approve("p", Tools, { grantedBy: "ann" });
    published.length = 0;
    await grants.revoke("p", Tools, "ann");
    await audit.flush();
    expect(published).toEqual([expect.objectContaining({ kind: PluginAuditKind.GrantTransition, actor: "ann" })]);
  });

  test("a write that did not commit records nothing", async () => {
    const { grants, audit, published } = world({ failWrites: true });
    await grants.approve("p", Tools, { grantedBy: "ann" });
    await audit.flush();
    expect(published).toEqual([]);
  });
});

describe("denied and sensitive use", () => {
  test("a denied use is a CapabilityDenied fact with the tier and code hash", async () => {
    const { audit, published } = world();
    audit.denied("p", Tools);
    await audit.flush();
    expect(published).toEqual([expect.objectContaining({ kind: PluginAuditKind.CapabilityDenied, plugin: "p", capability: Tools, tier: PluginTrust.User, code_hash: "h1" })]);
  });

  const uses: readonly { capability: string; recorded: boolean }[] = [
    { capability: PluginCapability.Secrets, recorded: true },
    { capability: `${PluginCapability.Network}:example.com`, recorded: true },
    { capability: `${PluginCapability.Native}:shell`, recorded: true },
    { capability: Tools, recorded: false },
  ];
  test.each(uses)("sensitiveUse of $capability is recorded: $recorded", async ({ capability, recorded }) => {
    const { audit, published } = world();
    audit.sensitiveUse("p", capability);
    await audit.flush();
    expect(published.map((fact) => fact.kind)).toEqual(recorded ? [PluginAuditKind.SensitiveUse] : []);
  });
});

describe("append only", () => {
  test("the audit module offers no update and no delete", () => {
    const source = readFileSync(`${import.meta.dir}/../../packages/host/src/PluginAudit.ts`, "utf8");
    expect(source).not.toMatch(/\b(update|delete|remove|clear|purge)\w*\s*\(/i);
  });
});
