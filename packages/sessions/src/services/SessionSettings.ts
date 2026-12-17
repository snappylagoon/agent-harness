/**
 * A session's own settings, the session layer of the ladder: `getSessionSettings`, `updateSessionSettings`.
 *
 * It is the same sparse `SessionConfig` a session type's layer is (`SettingsLayer`), laid over the type's, so a session
 * inherits its type's settings and overrides only what it sets. Like the type's it is append-only: an update writes a new
 * version. Who may write it: whoever may change the session (`SessionAction.Admin`, the right of `updateSession`), except
 * that a key which would make the session MORE permissive than its type is refused unless the caller is an operator
 * (`canConfigureTypes`, the right to write the type's own layer): see `widenings`.
 */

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

// ── get ────────────────────────────────────────────────────────────────────────

export type GetSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The session's own layer at this version; the latest when left out. */
  readonly version?: number | null;
};

export type GetSessionSettingsOutput = {
  readonly sessionId: string;
  readonly sessionType: string;
  /** The session's own layer (its latest version), null while it overrides nothing. */
  readonly settings: SessionSettings | null;
  /** The type's latest layer, the one this session inherits. */
  readonly typeSettings: SessionTypeSettings | null;
  /** The session's active primary binding to an agent: its layer sits between the type's and the session's. Null: none. */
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

/** A version of the session's own layer: 0 is the empty layer (null); one that does not exist is `settings_version_not_found`. */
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

// ── list ───────────────────────────────────────────────────────────────────────

export type ListSessionSettingsVersionsInput = { readonly caller: AiCaller; readonly sessionId: string };

export type ListSessionSettingsVersionsOutput = {
  /** Newest first. */
  readonly items: readonly SessionSettings[];
};

export async function listSessionSettingsVersions(
  env: SessionEnv,
  input: ListSessionSettingsVersionsInput,
): Promise<ListSessionSettingsVersionsOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  return { items: await env.uow.sessionSettings.versions(session.id) };
}

// ── update ─────────────────────────────────────────────────────────────────────

/**
 * What to set. By default it is **merged over the session's latest layer**: what it sets changes, the rest is kept. With
 * `replace: true` the new version is exactly this. `unset` resets keys to inherit (dotted paths of the layer, such as
 * `agent.budget.maxSteps`; a group resets all it holds); `replace: true` with nothing else resets the whole layer.
 */
export type UpdateSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly config?: SessionConfig;
  readonly replace?: boolean;
  readonly unset?: readonly string[];
  /** The version the caller saw: 0 for none; refused if stale. */
  readonly expectedVersion?: number | null;
  /** Set by a restore only: the version being put back, carried on `config_change` as `restored_from`. */
  readonly restoredFrom?: number | null;
};

export type UpdateSessionSettingsOutput = {
  /** The new version, or the latest one when nothing changed (null: the session still has none). */
  readonly settings: SessionSettings | null;
  /** False when the result is what the latest layer already is: no new version is written. */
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

// ── diff and restore ───────────────────────────────────────────────────────────

export type DiffSessionSettingsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** Default: the one before `to`. 0 is the empty layer. */
  readonly from?: number | null;
  /** Default: the latest. */
  readonly to?: number | null;
};

export type DiffSessionSettingsOutput = ConfigDiff & { readonly from: number; readonly to: number };

/** What changed between two versions of the session's own layer, in the common diff shape. */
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
  /** The version to put back (1 or more). */
  readonly version: number;
  /** The version the caller saw as the latest: 0 for none; refused if stale. */
  readonly expectedVersion?: number | null;
};

export type RestoreSessionSettingsOutput = UpdateSessionSettingsOutput & { readonly restoredFrom: number };

/**
 * Put an old version back: a NEW version with that version's config, written by the update path, so every guard of an
 * update runs again (the right to change the session, the type's graph, the widening guard, the stale `expectedVersion`,
 * the model-switch hooks). Putting back what is already the latest writes nothing.
 */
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

/** A new session's layer is its source's, as a first version: a branch into a new session keeps the settings it had. */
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

/** What the session runs with: its type's latest layer, then its agent's, then its own over them (`effectiveSessionConfig`). */
export async function sessionConfigOf(env: SessionEnv, session: Session): Promise<SessionConfig> {
  return effectiveSessionConfig(
    await env.uow.sessionTypes.latestSettings(session.sessionType),
    await env.uow.sessionSettings.latest(session.id),
    agentLayerOf(await activeBindingOf(env.uow, session.id)),
  );
}
