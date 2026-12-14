/** `plugins.set_enabled` and `plugins.reset` (docs/specs/PLUGINS_MANAGER_PLAN.md): change a shipped row and the person's override of it together. */

import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import type { IKernel } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";

import { publishHostEvent } from "./Changes";
import { listPlugins } from "./Commands";
import type { PluginListed } from "./Commands";
import type { PluginOverrides } from "./PluginOverrides";

type Overridable = Parameters<typeof listPlugins>[0] & { readonly tenant: string; readonly kernel: IKernel; readonly pluginOverrides: PluginOverrides; bus(): Promise<Bus> };

const rowOf = (host: Overridable, id: string): PluginListed => {
  const row = listPlugins(host).items.find((item) => item.id === id);
  if (row === undefined) {
    throw new SessionRefused("invalid_input", `no plugin "${id}"`);
  }
  return row;
};

/** `plugins.set_enabled`: switch the row, keep the choice. Equal to the shipped value, the override is dropped (the plugin is `builtin` again). */
export async function setPluginEnabled(host: Overridable, input: { readonly id: string; readonly enabled: boolean }): Promise<PluginListed> {
  const row = rowOf(host, input.id);
  if (!input.enabled && !row.canDisable) {
    throw new SessionRefused("invalid_input", `plugin "${input.id}" provides a service the host needs; it cannot be turned off`);
  }
  const shipped = host.pluginOverrides.shippedEnabled(host.kernel, input.id);
  const { [input.id]: _dropped, ...others } = host.pluginOverrides.current();
  host.pluginOverrides.write(input.enabled === shipped ? others : { ...others, [input.id]: { enabled: input.enabled } });
  await host.kernel.replace(input.id, { enabled: input.enabled });
  const changed = rowOf(host, input.id);
  await publishHostEvent(host, input.enabled ? EventType.PluginEnabled : EventType.PluginDisabled, input.id, { plugin_id: input.id, origin: changed.origin });
  return changed;
}

/** `plugins.reset`: drop the override and put the row as shipped. */
export async function resetPlugin(host: Overridable, input: { readonly id: string }): Promise<PluginListed> {
  rowOf(host, input.id);
  const { [input.id]: _dropped, ...others } = host.pluginOverrides.current();
  host.pluginOverrides.write(others);
  const enabled = host.pluginOverrides.shippedEnabled(host.kernel, input.id);
  await host.kernel.replace(input.id, { enabled });
  const changed = rowOf(host, input.id);
  await publishHostEvent(host, enabled ? EventType.PluginEnabled : EventType.PluginDisabled, input.id, { plugin_id: input.id, origin: changed.origin });
  return changed;
}

