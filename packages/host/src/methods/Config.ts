/**
 * The host methods of configuration (docs/specs/PROTOCOL_CATALOGUE.md 4.9) and the two access helpers (G0): the setting keys, a coded
 * `explain` refusal, and the session types and their settings layer. Functions over the host; `Host.ts` delegates in one line each.
 */

import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { canAdminTenant } from "@agent-harness/sessions";
import {
  getSessionType,
  getSessionTypeSettings,
  listSessionTypeSettingsVersions,
  diffSessionTypeSettings,
  listSessionTypes,
  restoreSessionTypeSettings,
  updateSessionTypeSettings,
} from "@agent-harness/sessions/services";
import type {
  DiffSessionTypeSettingsInput,
  DiffSessionTypeSettingsOutput,
  GetSessionTypeInput,
  GetSessionTypeOutput,
  GetSessionTypeSettingsInput,
  GetSessionTypeSettingsOutput,
  ListSessionTypeSettingsVersionsInput,
  ListSessionTypeSettingsVersionsOutput,
  ListSessionTypesInput,
  ListSessionTypesOutput,
  RestoreSessionTypeSettingsInput,
  RestoreSessionTypeSettingsOutput,
  UpdateSessionTypeSettingsInput,
  UpdateSessionTypeSettingsOutput,
} from "@agent-harness/sessions/services";
import type { AiCaller } from "@agent-harness/core";
import { settingKeys } from "../Explain";
import type { IHost } from "../Host";

/** The keys of a session's settings (dotted, camelCase as the schema spells them) and the host's own keys. */
export type SettingKeys = { readonly keys: readonly string[]; readonly hostKeys: readonly string[] };

/** The host keys `explain` accepts besides the setting paths. */
const HOST_KEYS: readonly string[] = ["embedding", "tenant", "storage", "secrets", "auth", "worker"];

export function listSettingKeys(): SettingKeys {
  return { keys: settingKeys(), hostKeys: HOST_KEYS };
}

/** Whether `caller` administers `tenant` (default: the host's): the access policy shows it every session of the tenant. */
export function isTenantAdmin(host: IHost, caller: AiCaller, tenant: string = host.tenant): boolean {
  return canAdminTenant(liveAccess(host.kernel.root), caller, tenant);
}

/** Whether `caller` is an operator of the deployment: may write the settings of a session type (`canConfigureTypes`). */
export function isOperator(host: IHost, caller: AiCaller): boolean {
  return liveAccess(host.kernel.root).canConfigureTypes?.(caller) ?? false;
}

export async function listTypes(host: IHost, input: ListSessionTypesInput): Promise<ListSessionTypesOutput> {
  return await host.withEnv((env) => listSessionTypes(env, input));
}

export async function getType(host: IHost, input: GetSessionTypeInput): Promise<GetSessionTypeOutput> {
  return await host.withEnv((env) => getSessionType(env, input));
}

export async function getTypeSettings(host: IHost, input: GetSessionTypeSettingsInput): Promise<GetSessionTypeSettingsOutput> {
  return await host.withEnv((env) => getSessionTypeSettings(env, input));
}

export async function listTypeSettingsVersions(host: IHost, input: ListSessionTypeSettingsVersionsInput): Promise<ListSessionTypeSettingsVersionsOutput> {
  return await host.withEnv((env) => listSessionTypeSettingsVersions(env, input));
}

/** Write a new settings version. Refused `type_settings_forbidden` unless the caller is an operator (`canConfigureTypes`, checked by the service). */
export async function updateTypeSettings(host: IHost, input: UpdateSessionTypeSettingsInput): Promise<UpdateSessionTypeSettingsOutput> {
  return await host.withEnv((env) => updateSessionTypeSettings(env, input));
}

/** Put an old settings version back as a new one, through the update path: every guard of an update runs again (`type_settings_forbidden`, `session_graph_fixed`, the stale `expectedVersion`). */
export async function restoreTypeSettings(host: IHost, input: RestoreSessionTypeSettingsInput): Promise<RestoreSessionTypeSettingsOutput> {
  return await host.withEnv((env) => restoreSessionTypeSettings(env, input));
}

/** What changed between two versions of a type's settings (the common diff shape of `versions.diff`). */
export async function diffTypeSettings(host: IHost, input: DiffSessionTypeSettingsInput): Promise<DiffSessionTypeSettingsOutput> {
  return await host.withEnv((env) => diffSessionTypeSettings(env, input));
}
