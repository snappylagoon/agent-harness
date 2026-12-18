/**
 * `plugins.audit.list` (docs/PLUGIN_CAPABILITIES.md, "Audit"): the latest stored `plugin.audit` events of the host bus, newest first, cut down to
 * five fields. The method is `config:admin`, so the scope already decided who reads; the rows hold no actor, no hash and no payload.
 */

import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent, PluginAuditKind, PluginAuditPayload } from "@agent-harness/event-bus";

import type { OpsHost } from "./Context";
import { eventInHostTenant } from "./Events";

export const PLUGIN_AUDIT_DEFAULT_LIMIT = 50;
const PAGE = 500;

/** One row of the list, in the wire spelling. */
export interface IPluginAuditRow {
  readonly plugin: string;
  readonly capability: string;
  readonly tier: string;
  readonly kind: PluginAuditKind;
  readonly at: number;
}

export type PluginAuditListHost = Pick<OpsHost, "tenant"> & { bus(): Promise<Bus> };

const rowOf = (event: BusEvent): IPluginAuditRow => {
  const data = event.data as unknown as PluginAuditPayload;
  return { plugin: data.plugin, capability: data.capability, tier: data.tier, kind: data.kind, at: data.at };
};

export async function listPluginAudit(host: PluginAuditListHost, input: { readonly caller: AiCaller; readonly limit?: number }): Promise<readonly IPluginAuditRow[]> {
  const limit = input.limit ?? PLUGIN_AUDIT_DEFAULT_LIMIT;
  const bus = await host.bus();
  const latest: BusEvent[] = [];
  let cursor = 0;
  for (;;) {
    const page = await bus.read([EventType.PluginAudit], cursor, PAGE);
    for (const event of page.events) {
      cursor = event.seq;
      if (eventInHostTenant(host, event)) {
        latest.push(event);
        if (latest.length > limit) latest.shift();
      }
    }
    if (page.events.length < PAGE) break;
  }
  return latest.reverse().map(rowOf);
}
