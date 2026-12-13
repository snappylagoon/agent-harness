/**
 * The host methods of a session's own settings (`getSessionSettings`, `updateSessionSettings`): the session layer over its
 * type's, with what the session runs with and the layer each setting comes from (the machinery of `explain`, one key at a time).
 * Functions over the host; `Host.ts` delegates in one line each.
 */

import { diffSessionSettings, getSessionSettings, listSessionSettingsVersions, restoreSessionSettings, updateSessionSettings } from "@agent-harness/sessions/services";
import type {
  DiffSessionSettingsInput,
  DiffSessionSettingsOutput,
  ListSessionSettingsVersionsOutput,
  UpdateSessionSettingsInput,
} from "@agent-harness/sessions/services";
import type { AiCaller } from "@agent-harness/core";
import { settingKeys } from "../Explain";
import type { IExplained, SettingLayer } from "../Explain";
import type { IHost } from "../Host";
import { isOperator } from "./Config";

/** A session's settings as a caller reads them. */
export type SessionSettingsView = {
  readonly sessionId: string;
  readonly sessionType: string;
  /** 0 while the session overrides nothing. */
  readonly version: number;
  /** The session's own layer: sparse, what it overrides. */
  readonly config: object;
  /** The version of the type's layer the session inherits, null when the type has none. */
  readonly typeVersion: number | null;
  /** The value of every setting some layer or the code sets, nested as the schema spells it. */
  readonly effective: object;
  /** What the session would run with if its own layer set nothing (its type's, else the code's): what a reset gives. */
  readonly inherited: object;
  /** The layer each dotted key of `effective` came from. */
  readonly sources: Readonly<Record<string, Exclude<SettingLayer, "call">>>;
  /** Whether the caller may make the session more permissive than its type (an operator). */
  readonly canWiden: boolean;
  readonly createdAt: Date | null;
  readonly createdBy: string | null;
};

function setAt(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let current = target;
  for (const name of path.slice(0, -1)) {
    const next = current[name];
    if (next === null || typeof next !== "object") {
      current[name] = {};
    }
    current = current[name] as Record<string, unknown>;
  }
  const last = path[path.length - 1];
  if (last !== undefined) {
    current[last] = value;
  }
}

/** The effective settings and their sources, from one `explain` per key of the schema. */
export function effectiveOf(explain: (key: string) => IExplained): Pick<SessionSettingsView, "effective" | "sources"> {
  const effective: Record<string, unknown> = {};
  const sources: Record<string, Exclude<SettingLayer, "call">> = {};
  for (const key of settingKeys()) {
    const found = explain(key);
    if (found.layer === "unset" || found.value === undefined) {
      continue;
    }
    setAt(effective, key.split("."), found.value);
    sources[key] = found.layer === "call" ? "session" : found.layer;
  }
  return { effective, sources };
}

/** `version`: show the session's own layer at that version (`effective`, `inherited` and `sources` stay the latest's). */
export async function getSettingsView(
  host: IHost,
  input: { readonly caller: AiCaller; readonly sessionId: string; readonly version?: number | null },
): Promise<SessionSettingsView> {
  const read = await host.withEnv((env) => getSessionSettings(env, input));
  const explain = await host.explainer({ sessionId: input.sessionId, caller: input.caller });
  // what a reset gives: the type's layer and the agent's, without the session's own
  const below = await host.explainer({ sessionId: input.sessionId, caller: input.caller, skipSession: true });
  return {
    sessionId: read.sessionId,
    sessionType: read.sessionType,
    version: read.settings?.version ?? 0,
    config: read.settings?.config ?? {},
    typeVersion: read.typeSettings?.version ?? null,
    ...effectiveOf(explain),
    inherited: effectiveOf(below).effective,
    canWiden: isOperator(host, input.caller),
    createdAt: read.settings?.createdAt ?? null,
    createdBy: read.settings?.createdBy ?? null,
  };
}

export async function updateSettings(
  host: IHost,
  input: UpdateSessionSettingsInput,
): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }> {
  const written = await host.withEnv((env) => updateSessionSettings(env, input));
  return { settings: await getSettingsView(host, input), changed: written.changed };
}

export async function listSettingsVersions(host: IHost, input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<ListSessionSettingsVersionsOutput> {
  return await host.withEnv((env) => listSessionSettingsVersions(env, input));
}

/** Put an old version back as a new one, through the update path (the widening guard and the stale check run again); the view of the result. */
export async function restoreSettings(
  host: IHost,
  input: { readonly caller: AiCaller; readonly sessionId: string; readonly version: number; readonly expectedVersion?: number | null },
): Promise<{ readonly settings: SessionSettingsView; readonly changed: boolean }> {
  const restored = await host.withEnv((env) => restoreSessionSettings(env, input));
  return { settings: await getSettingsView(host, { caller: input.caller, sessionId: input.sessionId }), changed: restored.changed };
}

export async function diffSettings(host: IHost, input: DiffSessionSettingsInput): Promise<DiffSessionSettingsOutput> {
  return await host.withEnv((env) => diffSessionSettings(env, input));
}
