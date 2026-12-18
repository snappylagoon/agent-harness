import { PluginCapability } from "./Capabilities";
import type { PluginCapabilityName } from "./Capabilities";

// Safe mode, the per-plugin kill order and the global kill flag (docs/PLUGIN_CAPABILITIES.md, "Safe mode, kill switch, audit").

/** `1`: only bundled plugins mount (safe mode). The one home of the name; the UI plugin store reads it from here. */
export const SAFE_MODE_ENV = "AGENT_HARNESS_SAFE_MODE";

/** True when the environment asks for safe mode. */
export const safeModeFromEnv = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => env[SAFE_MODE_ENV] === "1";

/** The stages of a kill, in order: what a plugin put in hooks, then in the turn tools, then its services (the registrations, last). */
export const KillStage = { Hooks: "hooks", TurnTools: PluginCapability.TurnTools, Services: "services" } as const;
export type KillStage = (typeof KillStage)[keyof typeof KillStage];

export const KILL_ORDER: readonly KillStage[] = [KillStage.Hooks, KillStage.TurnTools, KillStage.Services];

/** A registry of hooks, turn tools or services plugs in here: it drops everything the plugin put there. */
export type IKillHandler = (pluginId: string) => void | Promise<void>;

/** The stages a kill runs, in `KILL_ORDER`, out of the stages that have a handler. A stage listed twice runs once. */
export function killPlan(withHandlers: Iterable<KillStage>): KillStage[] {
  const has = new Set(withHandlers);
  return KILL_ORDER.filter((stage) => has.has(stage));
}

/** What one kill did: the stages it ran and the error of each stage that threw (a throwing stage does not stop the next ones). */
export interface IKillReport {
  readonly id: string;
  readonly stages: readonly { readonly stage: KillStage; readonly error?: string }[];
}

/** The capability a refusal by the global kill names (the refusal is the existing `capability_denied`; the flag has no capability of its own). */
export const KILLED_CAPABILITY: PluginCapabilityName = PluginCapability.ContributeTools;

export const SAFE_MODE_REASON = "safe mode: only bundled plugins mount";
