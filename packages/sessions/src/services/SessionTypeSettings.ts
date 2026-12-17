/**
 * A session type's settings, the type's layer of the ladder: `getSessionTypeSettings`,
 * `listSessionTypeSettingsVersions`, `updateSessionTypeSettings`.
 *
 * A layer is a sparse `SessionConfig`, a prompt pin and the type's `runtime` (which session graph its sessions are, and
 * the harness that runs them), and is **append-only**: an update writes a new version and never touches an old one, so a
 * turn that ran on version 3 keeps meaning version 3. Like the type itself, this is configuration and not a person's
 * data, so who may write it is the controller's to decide.
 */

import { isDeepStrictEqual } from "node:util";

import { ModelSwitchReason } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core";
import { canConfigureTypes } from "../Access";
import { switchingModel } from "../ModelSwitch";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import {
  newSessionTypeSettings,
  sessionConfigOverriddenBy,
  SessionConfigSchema,
  SessionRuntimeSchema,
} from "../records";
import type {
  SessionConfig,
  SessionRuntime,
  SessionRuntimeInput,
  SessionType,
  SessionTypeSettings,
} from "../records";
import { EMPTY_CONFIG, diffConfigs } from "../SettingsLadder";
import type { ConfigDiff } from "../SettingsLadder";
import { changedKeys, ConfigLayer, emitConfigChange } from "../Hooks";
import { requireGraphSettings, requireHarness, requireIntRange, sameSets } from "./Support";
import type { SessionEnv } from "./Support";

async function typeOf(env: SessionEnv, code: string): Promise<SessionType> {
  const found = await env.uow.sessionTypes.get(code);
  if (found === null) {
    throw new SessionNotFound("session_type_not_found", `no session type '${code}'`);
  }
  return found;
}

// ── get ────────────────────────────────────────────────────────────────────────

export type GetSessionTypeSettingsInput = {
  readonly caller: AiCaller;
  readonly code: string;
  /** The latest when left out. */
  readonly version?: number | null;
};

export type GetSessionTypeSettingsOutput = {
  /** Null while the type has no settings: a valid state, not an error. */
  readonly settings: SessionTypeSettings | null;
};

export async function getSessionTypeSettings(
  env: SessionEnv,
  input: GetSessionTypeSettingsInput,
): Promise<GetSessionTypeSettingsOutput> {
  if (input.version !== undefined && input.version !== null) {
    requireIntRange("version", input.version, 1);
  }
  await typeOf(env, input.code);
  if (input.version === undefined || input.version === null) {
    return { settings: await env.uow.sessionTypes.latestSettings(input.code) };
  }
  for (const layer of await env.uow.sessionTypes.settingsVersions(input.code)) {
    if (layer.version === input.version) {
      return { settings: layer };
    }
  }
  throw new SessionNotFound("settings_version_not_found", `${input.code} has no settings version ${input.version}`);
}

// ── list ───────────────────────────────────────────────────────────────────────

export type ListSessionTypeSettingsVersionsInput = { readonly caller: AiCaller; readonly code: string };

export type ListSessionTypeSettingsVersionsOutput = {
  /** Newest first. */
  readonly items: readonly SessionTypeSettings[];
};

export async function listSessionTypeSettingsVersions(
  env: SessionEnv,
  input: ListSessionTypeSettingsVersionsInput,
): Promise<ListSessionTypeSettingsVersionsOutput> {
  await typeOf(env, input.code);
  return { items: await env.uow.sessionTypes.settingsVersions(input.code) };
}

// ── update ─────────────────────────────────────────────────────────────────────

/**
 * What to set. By default it is **merged over the latest version**: what it sets changes, the rest is kept. With
 * `replace: true` the new version is exactly this, so leaving a setting out resets it to inherit (a layer cannot clear a
 * setting by naming it: `null` is "left out"). `runtime` left out keeps the latest's, even under `replace`.
 */
export type UpdateSessionTypeSettingsInput = {
  readonly caller: AiCaller;
  readonly code: string;
  readonly config?: SessionConfig;
  /** Which session graph and harness. */
  readonly runtime?: SessionRuntime | SessionRuntimeInput | null;
  readonly replace?: boolean;
  /** The version the caller saw: 0 for none; refused if stale. */
  readonly expectedVersion?: number | null;
  /** Set by a restore only: the version being put back, carried on `config_change` as `restored_from`. */
  readonly restoredFrom?: number | null;
};

export type UpdateSessionTypeSettingsOutput = {
  /** The new version, or the latest one when nothing changed. */
  readonly settings: SessionTypeSettings;
  /** False when the result is what the latest version already is: no new version is written. */
  readonly changed: boolean;
};

/** Whether a layer already says this: compared as what it sets, so defaults do not count. */
function same(left: SessionTypeSettings, config: SessionConfig, runtime: SessionRuntime | null): boolean {
  return sameSets(left.config, config) && isDeepStrictEqual(left.runtime, runtime);
}

/**
 * Write a new version. The caller must be allowed to configure types (`canConfigureTypes`: the access port's
 * `canConfigureTypes`, or else a caller who sees every session of every tenant), or the call is refused
 * `type_settings_forbidden`.
 */
export async function updateSessionTypeSettings(
  env: SessionEnv,
  input: UpdateSessionTypeSettingsInput,
): Promise<UpdateSessionTypeSettingsOutput> {
  if (!canConfigureTypes(env.access, input.caller)) {
    throw new SessionForbidden("type_settings_forbidden", "you may not write the settings of a session type");
  }
  return await applySessionTypeSettings(env, input);
}

/** The write without the access check: the host's own seeding (`seedSessionTypes`) is not a caller's request. */
export async function applySessionTypeSettings(
  env: SessionEnv,
  input: UpdateSessionTypeSettingsInput,
): Promise<UpdateSessionTypeSettingsOutput> {
  if (input.expectedVersion !== undefined && input.expectedVersion !== null) {
    requireIntRange("expectedVersion", input.expectedVersion, 0);
  }
  const given = SessionConfigSchema.parse(input.config ?? {});
  const kind = await typeOf(env, input.code);
  const repository = env.uow.sessionTypes;
  const latest = await repository.latestSettings(kind.code);
  const seen = latest !== null ? latest.version : 0;
  if (input.expectedVersion !== undefined && input.expectedVersion !== null && input.expectedVersion !== seen) {
    throw new SessionConflict(
      "settings_version_conflict",
      `settings are at version ${seen}, not ${input.expectedVersion}: read them again`,
    );
  }
  const carried = latest !== null && !(input.replace ?? false);
  const config = sessionConfigOverriddenBy(carried ? latest.config : EMPTY_CONFIG, given);
  let runtime: SessionRuntime | null;
  if (input.runtime !== undefined) {
    runtime = input.runtime === null ? null : SessionRuntimeSchema.parse(input.runtime);
  } else {
    // What a type is does not reset with its settings.
    runtime = latest !== null ? latest.runtime : null;
  }
  if (config.harness !== undefined) {
    throw new SessionRefused("type_harness_in_runtime", "a type names its harness in its runtime (runtime.harness), not in its settings: only a session sets harness there");
  }
  requireGraphSettings(runtime, config);
  requireHarness(env, runtime);
  const heldKind = latest !== null && latest.runtime !== null ? latest.runtime.graph : null;
  if (heldKind !== null && (runtime === null || runtime.graph !== heldKind)) {
    if ((await env.uow.sessions.countOfType(kind.code)) > 0) {
      throw new SessionConflict(
        "session_graph_fixed",
        `${kind.code} has sessions of the ${heldKind} session graph: a type keeps its session graph once it has sessions`,
      );
    }
  }
  if (latest !== null && same(latest, config, runtime)) {
    return { settings: latest, changed: false };
  }
  const written = newSessionTypeSettings({
    sessionType: kind.code,
    version: seen + 1,
    config,
    runtime,
    createdAt: env.clock.now(),
    createdBy: input.caller.id,
  });
  const before = latest?.config.agent?.generation?.text?.model ?? null;
  const after = config.agent?.generation?.text?.model ?? null;
  const write = async (): Promise<void> => await repository.addSettings(written);
  if (after !== null) {
    // a model the layer now names, other than the one it named: the type's sessions will run another
    await switchingModel(
      env,
      { sessionId: null, tenant: kind.ownerTenant, turnId: null, sessionType: kind.code },
      { from: before, to: after, reason: ModelSwitchReason.SettingsUpdate },
      write,
    );
  } else {
    await write();
  }
  emitConfigChange(env, {
    layer: ConfigLayer.SessionType,
    targetId: kind.code,
    keys: [
      ...changedKeys(latest?.config ?? EMPTY_CONFIG, config),
      ...changedKeys({ runtime: latest?.runtime ?? null }, { runtime: runtime }),
    ],
    sessionType: kind.code,
    restoredFrom: input.restoredFrom ?? null,
  });
  return { settings: written, changed: true };
}

// ── diff and restore ───────────────────────────────────────────────────────────

/** A version of the type's settings: 0 is the empty layer (null); one that does not exist is `settings_version_not_found`. */
async function typeVersion(env: SessionEnv, code: string, version: number): Promise<SessionTypeSettings | null> {
  if (version === 0) {
    return null;
  }
  for (const layer of await env.uow.sessionTypes.settingsVersions(code)) {
    if (layer.version === version) {
      return layer;
    }
  }
  throw new SessionNotFound("settings_version_not_found", `${code} has no settings version ${version}`);
}

export type DiffSessionTypeSettingsInput = {
  readonly caller: AiCaller;
  readonly code: string;
  /** Default: the one before `to`. 0 is the empty layer. */
  readonly from?: number | null;
  /** Default: the latest. */
  readonly to?: number | null;
};

export type DiffSessionTypeSettingsOutput = ConfigDiff & { readonly from: number; readonly to: number };

/** What changed between two versions of a type's settings (config and `runtime`), in the common diff shape. */
export async function diffSessionTypeSettings(env: SessionEnv, input: DiffSessionTypeSettingsInput): Promise<DiffSessionTypeSettingsOutput> {
  for (const [name, value] of [["from", input.from], ["to", input.to]] as const) {
    if (value !== undefined && value !== null) {
      requireIntRange(name, value, 0);
    }
  }
  await typeOf(env, input.code);
  const latest = await env.uow.sessionTypes.latestSettings(input.code);
  const to = input.to ?? (latest !== null ? latest.version : 0);
  const from = input.from ?? Math.max(to - 1, 0);
  const left = await typeVersion(env, input.code, from);
  const right = await typeVersion(env, input.code, to);
  const diff = diffConfigs(left?.config ?? null, right?.config ?? null, { from: left?.runtime ?? null, to: right?.runtime ?? null });
  return { from, to, ...diff };
}

export type RestoreSessionTypeSettingsInput = {
  readonly caller: AiCaller;
  readonly code: string;
  /** The version to put back (1 or more). */
  readonly version: number;
  /** The version the caller saw as the latest: 0 for none; refused if stale. */
  readonly expectedVersion?: number | null;
};

export type RestoreSessionTypeSettingsOutput = UpdateSessionTypeSettingsOutput & { readonly restoredFrom: number };

/**
 * Put an old version back: a NEW version with that version's config and runtime, written by the update path, so every
 * guard of an update runs again (the right to configure types, the graph and harness checks, `session_graph_fixed`, the
 * stale `expectedVersion`, the model-switch hooks). Putting back what is already the latest writes nothing.
 */
export async function restoreSessionTypeSettings(
  env: SessionEnv,
  input: RestoreSessionTypeSettingsInput,
): Promise<RestoreSessionTypeSettingsOutput> {
  requireIntRange("version", input.version, 1);
  if (!canConfigureTypes(env.access, input.caller)) {
    throw new SessionForbidden("type_settings_forbidden", "you may not write the settings of a session type");
  }
  await typeOf(env, input.code);
  const old = await typeVersion(env, input.code, input.version);
  const result = await updateSessionTypeSettings(env, {
    caller: input.caller,
    code: input.code,
    config: old!.config,
    runtime: old!.runtime,
    replace: true,
    expectedVersion: input.expectedVersion,
    restoredFrom: input.version,
  });
  return { ...result, restoredFrom: input.version };
}
