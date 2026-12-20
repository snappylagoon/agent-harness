
import { AiCallerKind, AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { GrantStatus, PluginTrust } from "@agent-harness/kernel";
import type { GrantExpiry, IKernel } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";

import type { PluginGrants } from "../PluginGrants";
import { listPlugins } from "./Commands";
import type { PluginListed } from "./Commands";

type GrantHost = Parameters<typeof listPlugins>[0] & { readonly kernel: IKernel; readonly pluginGrants: PluginGrants };

type Named = { readonly caller: AiCaller; readonly id: string; readonly capability: string };

const person = (caller: AiCaller): string => {
  if (caller.kind !== AiCallerKind.User) {
    throw new SessionRefused(AiErrorCode.ForbiddenScope, "a person changes a plugin grant: a service or an agent cannot");
  }
  return caller.id;
};

async function remount(host: GrantHost, id: string): Promise<PluginListed> {
  const plugin = host.kernel.snapshot().plugins.find((row) => row.id === id);
  if (plugin !== undefined && plugin.trust !== PluginTrust.Bundled && plugin.enabled) {
    await host.kernel.replace(id).catch(() => undefined);
  }
  return listPlugins(host).items.find((row) => row.id === id) as PluginListed;
}

export async function approvePluginGrant(host: GrantHost, input: Named & { readonly confirmationId?: string; readonly expiry?: GrantExpiry }): Promise<PluginListed> {
  const grantedBy = person(input.caller);
  const outcome = await host.pluginGrants.approve(input.id, input.capability, {
    grantedBy,
    ...(input.confirmationId === undefined ? {} : { confirmationId: input.confirmationId }),
    ...(input.expiry === undefined ? {} : { expiry: input.expiry }),
  });
  return outcome.state?.status === GrantStatus.Granted && outcome.changed ? await remount(host, input.id) : (listPlugins(host).items.find((row) => row.id === input.id) as PluginListed);
}

export async function denyPluginGrant(host: GrantHost, input: Named): Promise<PluginListed> {
  const actor = person(input.caller);
  await host.pluginGrants.deny(input.id, input.capability, actor);
  return listPlugins(host).items.find((row) => row.id === input.id) as PluginListed;
}

export async function revokePluginGrant(host: GrantHost, input: Named): Promise<PluginListed> {
  const actor = person(input.caller);
  const outcome = await host.pluginGrants.revoke(input.id, input.capability, actor);
  return outcome.changed ? await remount(host, input.id) : (listPlugins(host).items.find((row) => row.id === input.id) as PluginListed);
}
