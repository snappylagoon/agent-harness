/**
 * `plugins.kill`, `plugins.safe_mode.set` and `plugins.kill_all.set` (docs/PLUGIN_CAPABILITIES.md, "Safe mode, kill switch, audit"): the
 * operator stops one plugin, asks for safe mode at the next boot, or turns the global kill flag on or off. Each one writes an audit fact.
 */

import type { AiCaller } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core";
import type { IKernel, IKillReport } from "@agent-harness/kernel";
import { SessionRefused } from "@agent-harness/sessions/services";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { PluginAuditKind } from "../PluginAudit";
import type { PluginAudit } from "../PluginAudit";
import type { PluginOverrides } from "./PluginOverrides";

/** The file that keeps the safe mode choice for the next boot, beside the plugin overrides file. Its presence is the flag. */
export const SAFE_MODE_FLAG_FILE = "safe-mode.flag";

export const safeModeFlagPath = (overridesPath: string | undefined): string | undefined =>
  overridesPath === undefined || overridesPath === "" ? undefined : join(dirname(overridesPath), SAFE_MODE_FLAG_FILE);

export const readSafeModeFlag = (overridesPath: string | undefined): boolean => {
  const path = safeModeFlagPath(overridesPath);
  return path !== undefined && existsSync(path);
};

export interface IKilledPlugin {
  readonly id: string;
  /** The stages the kill ran, in order, and the error of each stage that threw. */
  readonly stages: IKillReport["stages"];
  /** Whether the `enabled=false` choice was kept for the next boot (false when the host keeps no overrides file). */
  readonly persisted: boolean;
}

export interface ISafeModeSet {
  readonly enabled: boolean;
  /** Safe mode takes effect when the host restarts: the running plugins are not touched now. */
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

/** Kill one plugin and keep it off: the kernel runs its kill order, the person's override says `enabled: false`, and the trail records it. */
export async function killPluginNow(host: Pick<KillHost, "kernel" | "pluginOverrides" | "pluginAudit">, id: string, actor: string): Promise<IKilledPlugin> {
  if (!host.kernel.snapshot().plugins.some((plugin) => plugin.id === id)) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `no plugin "${id}"`);
  }
  // the audit names the tier and the code hash the plugin had when it was killed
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

/** Keep (or drop) the safe mode flag for the next boot; the running host does not change. */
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
