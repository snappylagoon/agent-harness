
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

export type SettingKeys = { readonly keys: readonly string[]; readonly hostKeys: readonly string[] };

const HOST_KEYS: readonly string[] = ["embedding", "tenant", "storage", "secrets", "auth", "worker"];

export function listSettingKeys(): SettingKeys {
  return { keys: settingKeys(), hostKeys: HOST_KEYS };
}

export function isTenantAdmin(host: IHost, caller: AiCaller, tenant: string = host.tenant): boolean {
  return canAdminTenant(liveAccess(host.kernel.root), caller, tenant);
}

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

export async function updateTypeSettings(host: IHost, input: UpdateSessionTypeSettingsInput): Promise<UpdateSessionTypeSettingsOutput> {
  return await host.withEnv((env) => updateSessionTypeSettings(env, input));
}

export async function restoreTypeSettings(host: IHost, input: RestoreSessionTypeSettingsInput): Promise<RestoreSessionTypeSettingsOutput> {
  return await host.withEnv((env) => restoreSessionTypeSettings(env, input));
}

export async function diffTypeSettings(host: IHost, input: DiffSessionTypeSettingsInput): Promise<DiffSessionTypeSettingsOutput> {
  return await host.withEnv((env) => diffSessionTypeSettings(env, input));
}
