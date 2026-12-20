
import { activeBindingOf } from "../EffectiveAgent";
import type { AiCaller } from "@agent-harness/core";
import { ModelSwitchReason } from "@agent-harness/agent";
import { SessionAction, canConfigureTypes } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound } from "../Errors";
import { changedKeys, ConfigLayer, emitConfigChange } from "../Hooks";
import { switchingModel } from "../ModelSwitch";
import { newSessionSettings, SessionConfigSchema, sessionConfigOverriddenBy } from "../records";
import type { Session, SessionAgent, SessionConfig, SessionSettings, SessionTypeSettings } from "../records";
import { widenings } from "../SettingsGuard";
import { EMPTY_CONFIG, agentLayerOf, diffConfigs, effectiveConfig, effectiveSessionConfig, withoutKeys } from "../SettingsLadder";
import type { ConfigDiff } from "../SettingsLadder";
import { loadSession, requireGraphSettings, requireHarnessName, requireIntRange, sameSets } from "./Support";
import type { SessionEnv } from "./Support";


export type GetSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly version?: number | null;
};

export type GetSessionSettingsOutput = {
  readonly sessionId: string;
  readonly sessionType: string;
  readonly settings: SessionSettings | null;
  readonly typeSettings: SessionTypeSettings | null;
  readonly binding: SessionAgent | null;
};

export async function getSessionSettings(env: SessionEnv, input: GetSessionSettingsInput): Promise<GetSessionSettingsOutput> {
  if (input.version !== undefined && input.version !== null) {
    requireIntRange("version", input.version, 1);
  }
  const session = await loadSession(env, input.sessionId, input.caller);
  return {
    sessionId: session.id,
    sessionType: session.sessionType,
    settings:
      input.version === undefined || input.version === null
        ? await env.uow.sessionSettings.latest(session.id)
        : await sessionVersion(env, session.id, input.version),
    typeSettings: await env.uow.sessionTypes.latestSettings(session.sessionType),
    binding: await activeBindingOf(env.uow, session.id),
  };
}

async function sessionVersion(env: SessionEnv, sessionId: string, version: number): Promise<SessionSettings | null> {
  if (version === 0) {
    return null;
  }
  for (const layer of await env.uow.sessionSettings.versions(sessionId)) {
    if (layer.version === version) {
      return layer;
    }
  }
  throw new SessionNotFound("settings_version_not_found", `session ${sessionId} has no settings version ${version}`);
}


export type ListSessionSettingsVersionsInput = { readonly caller: AiCaller; readonly sessionId: string };

export type ListSessionSettingsVersionsOutput = {
  readonly items: readonly SessionSettings[];
};

export async function listSessionSettingsVersions(
  env: SessionEnv,
  input: ListSessionSettingsVersionsInput,
): Promise<ListSessionSettingsVersionsOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return { items: await env.uow.sessionSettings.versions(session.id) };
}


export type UpdateSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly config?: SessionConfig;
  readonly replace?: boolean;
  readonly unset?: readonly string[];
  readonly expectedVersion?: number | null;
  readonly restoredFrom?: number | null;
};

export type UpdateSessionSettingsOutput = {
  readonly settings: SessionSettings | null;
  readonly changed: boolean;
};

export async function updateSessionSettings(env: SessionEnv, input: UpdateSessionSettingsInput): Promise<UpdateSessionSettingsOutput> {
  if (input.expectedVersion !== undefined && input.expectedVersion !== null) {
    requireIntRange("expectedVersion", input.expectedVersion, 0);
  }
  const given = SessionConfigSchema.parse(input.config ?? {});
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  const latest = await env.uow.sessionSettings.latest(session.id);
  const seen = latest !== null ? latest.version : 0;
  if (input.expectedVersion !== undefined && input.expectedVersion !== null && input.expectedVersion !== seen) {
    throw new SessionConflict(
      "settings_version_conflict",
      `settings are at version ${seen}, not ${input.expectedVersion}: read them again`,
    );
  }
  const before = latest?.config ?? EMPTY_CONFIG;
  const carried = latest !== null && !(input.replace ?? false);
  const config = withoutKeys(sessionConfigOverriddenBy(carried ? before : EMPTY_CONFIG, given), input.unset ?? []);
  const typeLayer = await env.uow.sessionTypes.latestSettings(session.sessionType);
  requireGraphSettings(typeLayer?.runtime ?? null, config);
  requireHarnessName(env, config.harness);
  if (!canConfigureTypes(env.access, input.caller)) {
    const type = effectiveConfig(typeLayer);
    const held = new Set(widenings(type, before));
    const wider = widenings(type, config).filter((key) => !held.has(key));
    if (wider.length > 0) {
      throw new SessionForbidden(
        "session_settings_forbidden",
        `${wider.join(", ")} would make this session more permissive than its type: only an operator may`,
      );
    }
  }
  if (sameSets(before, config)) {
    return { settings: latest, changed: false };
  }
  const written = newSessionSettings({
    sessionId: session.id,
    version: seen + 1,
    config,
    createdAt: env.clock.now(),
    createdBy: input.caller.id,
  });
  const from = before.agent?.generation?.text?.model ?? null;
  const to = config.agent?.generation?.text?.model ?? null;
  const write = async (): Promise<void> => await env.uow.sessionSettings.add(written);
  if (to !== null) {
    await switchingModel(
      env,
      { sessionId: session.id, tenant: session.tenant, turnId: null, sessionType: session.sessionType },
      { from, to, reason: ModelSwitchReason.SettingsUpdate },
      write,
    );
  } else {
    await write();
  }
  emitConfigChange(env, {
    layer: ConfigLayer.Session,
    targetId: session.id,
    keys: changedKeys(before, config),
    sessionId: session.id,
    tenant: session.tenant,
    sessionType: session.sessionType,
    restoredFrom: input.restoredFrom ?? null,
  });
  return { settings: written, changed: true };
}


export type DiffSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly from?: number | null;
  readonly to?: number | null;
};

export type DiffSessionSettingsOutput = ConfigDiff & { readonly from: number; readonly to: number };

export async function diffSessionSettings(env: SessionEnv, input: DiffSessionSettingsInput): Promise<DiffSessionSettingsOutput> {
  for (const [name, value] of [["from", input.from], ["to", input.to]] as const) {
    if (value !== undefined && value !== null) {
      requireIntRange(name, value, 0);
    }
  }
  const session = await loadSession(env, input.sessionId, input.caller);
  const latest = await env.uow.sessionSettings.latest(session.id);
  const to = input.to ?? (latest !== null ? latest.version : 0);
  const from = input.from ?? Math.max(to - 1, 0);
  const left = await sessionVersion(env, session.id, from);
  const right = await sessionVersion(env, session.id, to);
  return { from, to, ...diffConfigs(left?.config ?? null, right?.config ?? null) };
}

export type RestoreSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly version: number;
  readonly expectedVersion?: number | null;
};

export type RestoreSessionSettingsOutput = UpdateSessionSettingsOutput & { readonly restoredFrom: number };

export async function restoreSessionSettings(env: SessionEnv, input: RestoreSessionSettingsInput): Promise<RestoreSessionSettingsOutput> {
  requireIntRange("version", input.version, 1);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Admin });
  const old = await sessionVersion(env, session.id, input.version);
  const result = await updateSessionSettings(env, {
    caller: input.caller,
    sessionId: session.id,
    config: old!.config,
    replace: true,
    expectedVersion: input.expectedVersion,
    restoredFrom: input.version,
  });
  return { ...result, restoredFrom: input.version };
}

export async function copySessionSettings(env: SessionEnv, fromSessionId: string, toSessionId: string, by: AiCaller): Promise<void> {
  const latest = await env.uow.sessionSettings.latest(fromSessionId);
  if (latest === null) {
    return;
  }
  requireHarnessName(env, latest.config.harness);
  await env.uow.sessionSettings.add(
    newSessionSettings({ sessionId: toSessionId, version: 1, config: latest.config, createdAt: env.clock.now(), createdBy: by.id }),
  );
}

export async function sessionConfigOf(env: SessionEnv, session: Session): Promise<SessionConfig> {
  return effectiveSessionConfig(
    await env.uow.sessionTypes.latestSettings(session.sessionType),
    await env.uow.sessionSettings.latest(session.id),
    agentLayerOf(await activeBindingOf(env.uow, session.id)),
  );
}
