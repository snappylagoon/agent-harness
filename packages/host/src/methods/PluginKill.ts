
import type { AiCaller } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core";
import type { IKernel, IKillReport } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { PluginAuditKind } from "../PluginAudit";
import type { PluginAudit } from "../PluginAudit";
import type { PluginOverrides } from "./PluginOverrides";

export const SAFE_MODE_FLAG_FILE = "safe-mode.flag";

export const safeModeFlagPath = (overridesPath: string | undefined): string | undefined =>
  overridesPath === undefined || overridesPath === "" ? undefined : join(dirname(overridesPath), SAFE_MODE_FLAG_FILE);

export const readSafeModeFlag = (overridesPath: string | undefined): boolean => {
  const path = safeModeFlagPath(overridesPath);
  return path !== undefined && existsSync(path);
};

export interface IKilledPlugin {
  readonly id: string;
  readonly stages: IKillReport["stages"];
  readonly persisted: boolean;
}

export interface ISafeModeSet {
  readonly enabled: boolean;
  readonly takesEffect: "restart";
  readonly persisted: boolean;
}

export interface IKillAllSet {
  readonly enabled: boolean;
}

export type KillHost = {
  readonly kernel: IKernel;
  readonly pluginOverrides: PluginOverrides;
  readonly pluginAudit: PluginAudit;
  killPlugin(id: string, actor: string): Promise<IKilledPlugin>;
  setSafeMode(enabled: boolean, actor: string): ISafeModeSet;
  setGlobalKill(enabled: boolean, actor: string): Promise<IKillAllSet>;
};

export async function killPluginNow(host: Pick<KillHost, "kernel" | "pluginOverrides" | "pluginAudit">, id: string, actor: string): Promise<IKilledPlugin> {
  if (!host.kernel.snapshot().plugins.some((plugin) => plugin.id === id)) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `no plugin "${id}"`);
  }
  host.pluginAudit.recordFor(PluginAuditKind.Kill, id, "", actor);
  const report = await host.kernel.kill(id);
  let persisted = true;
  try {
    host.pluginOverrides.write({ ...host.pluginOverrides.current(), [id]: { enabled: false } });
  } catch {
    persisted = false;
  }
  return { id, stages: report.stages, persisted };
}

export function setSafeModeNow(host: Pick<KillHost, "kernel" | "pluginOverrides" | "pluginAudit">, enabled: boolean, actor: string): ISafeModeSet {
  const path = safeModeFlagPath(host.pluginOverrides.path);
  let persisted = false;
  if (path !== undefined) {
    if (enabled) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "safe mode: only bundled plugins mount\n");
    } else {
      rmSync(path, { force: true });
    }
    persisted = true;
  }
  host.pluginAudit.record({ plugin: "", capability: "", tier: "", codeHash: "", actor, kind: PluginAuditKind.SafeMode });
  return { enabled, takesEffect: "restart", persisted };
}

export async function setGlobalKillNow(host: Pick<KillHost, "kernel" | "pluginAudit">, enabled: boolean, actor: string): Promise<IKillAllSet> {
  await host.kernel.setGlobalKill(enabled);
  host.pluginAudit.record({ plugin: "", capability: "", tier: "", codeHash: "", actor, kind: PluginAuditKind.Kill });
  return { enabled };
}

type Called = { readonly caller: AiCaller };

export const killPlugin = async (host: KillHost, input: Called & { readonly id: string }): Promise<IKilledPlugin> => await host.killPlugin(input.id, input.caller.id);
export const setSafeMode = (host: KillHost, input: Called & { readonly enabled: boolean }): ISafeModeSet => host.setSafeMode(input.enabled, input.caller.id);
export const setGlobalKillFlag = async (host: KillHost, input: Called & { readonly enabled: boolean }): Promise<IKillAllSet> => await host.setGlobalKill(input.enabled, input.caller.id);
