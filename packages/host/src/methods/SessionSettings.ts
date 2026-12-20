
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

export type SessionSettingsView = {
  readonly sessionId: string;
  readonly sessionType: string;
  readonly version: number;
  readonly config: object;
  readonly typeVersion: number | null;
  readonly effective: object;
  readonly inherited: object;
  readonly sources: Readonly<Record<string, Exclude<SettingLayer, "call">>>;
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

export async function getSettingsView(
  host: IHost,
  input: { readonly caller: AiCaller; readonly sessionId: string; readonly version?: number | null },
): Promise<SessionSettingsView> {
  const read = await host.withEnv((env) => getSessionSettings(env, input));
  const explain = await host.explainer({ sessionId: input.sessionId, caller: input.caller });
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
