import { PluginCapability } from "./Capabilities";
import type { PluginCapabilityName } from "./Capabilities";


export const SAFE_MODE_ENV = "AGENT_HARNESS_SAFE_MODE";

export const safeModeFromEnv = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => env[SAFE_MODE_ENV] === "1";

export const KillStage = { Hooks: "hooks", TurnTools: PluginCapability.TurnTools, Services: "services" } as const;
export type KillStage = (typeof KillStage)[keyof typeof KillStage];

export const KILL_ORDER: readonly KillStage[] = [KillStage.Hooks, KillStage.TurnTools, KillStage.Services];

export type IKillHandler = (pluginId: string) => void | Promise<void>;

export function killPlan(withHandlers: Iterable<KillStage>): KillStage[] {
  const has = new Set(withHandlers);
  return KILL_ORDER.filter((stage) => has.has(stage));
}

export interface IKillReport {
  readonly id: string;
  readonly stages: readonly { readonly stage: KillStage; readonly error?: string }[];
}

export const KILLED_CAPABILITY: PluginCapabilityName = PluginCapability.ContributeTools;

export const SAFE_MODE_REASON = "safe mode: only bundled plugins mount";
