import { describe, expect, test } from "bun:test";

import { EventType, MemoryBus, PluginAuditKind } from "@agent-harness/event-bus";
import type { PluginAuditPayload } from "@agent-harness/event-bus";
import { listPluginAudit } from "@agent-harness/host/methods/PluginAuditList";

// `plugins.audit.list`: the stored `plugin.audit` events become rows of five fields, newest first, at most `limit`.

const TENANT = "t1";
const fact = (n: number): PluginAuditPayload => ({ kind: PluginAuditKind.Kill, plugin: `p${n}`, capability: "", tier: "user", code_hash: "h", actor: "ann", at: n, before_hash: "b", after_hash: "a" });

async function world(count: number) {
  const bus = new MemoryBus();
  for (let n = 1; n <= count; n++) {
    await bus.publish({ type: EventType.PluginAudit, source: "host", subject: `p${n}`, data: { ...fact(n), tenant: TENANT } });
  }
  // a fact of another tenant is not listed
  await bus.publish({ type: EventType.PluginAudit, source: "host", subject: "x", data: { ...fact(99), tenant: "other" } });
  return { tenant: TENANT, bus: async () => bus };
}

describe("listPluginAudit", () => {
  const table: readonly { name: string; count: number; limit: number | undefined; plugins: readonly string[] }[] = [
    { name: "the newest first, cut at the limit", count: 3, limit: 2, plugins: ["p3", "p2"] },
    { name: "all of them under the limit", count: 2, limit: undefined, plugins: ["p2", "p1"] },
    { name: "an empty trail", count: 0, limit: 5, plugins: [] },
  ];
  test.each(table)("$name", async ({ count, limit, plugins }) => {
    const rows = await listPluginAudit(await world(count), { caller: { id: "svc" } as never, ...(limit === undefined ? {} : { limit }) });
    expect(rows.map((row) => row.plugin)).toEqual([...plugins]);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(["at", "capability", "kind", "plugin", "tier"]);
    }
  });
});
