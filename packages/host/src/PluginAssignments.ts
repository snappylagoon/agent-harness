
import { PluginCapability, PluginStatus, PluginTrust, canonicalCapability, pickAssignmentOptions } from "@agent-harness/kernel";
import type { IAssignmentOfferScope, IAssignmentOptions, IKernel, PluginCapabilityName } from "@agent-harness/kernel";

import { TURN_TOOLS_MAX_TIMEOUT_MS, TURN_TOOLS_TIMEOUT_MS } from "./PluginTurnTools";

export function mayContribute(row: { readonly status: string; readonly capabilities: readonly string[]; readonly trust: string } | undefined, enabled: boolean): boolean {
  if (row === undefined || row.status !== PluginStatus.Active || !row.capabilities.some((name) => canonicalCapability(name as PluginCapabilityName) === PluginCapability.AssignmentOptions)) {
    return false;
  }
  return enabled || row.trust === PluginTrust.Bundled;
}

export interface PluginAssignmentOptionsOptions {
  readonly timeoutMs?: number;
  readonly enabled?: () => boolean;
  readonly log?: (source: string, reason: string) => void;
}

const TIMED_OUT = Symbol("timed out");

function fold(into: { issue?: "optional" | "required"; taskFolder?: "optional" }, next: IAssignmentOptions): void {
  if (next.issue === "required" || (next.issue === "optional" && into.issue === undefined)) {
    into.issue = next.issue;
  }
  if (next.taskFolder !== undefined) {
    into.taskFolder = next.taskFolder;
  }
}

export async function pluginAssignmentOptions(
  kernel: Pick<IKernel, "root" | "snapshot">,
  agentIds: readonly string[],
  scope: Pick<IAssignmentOfferScope, "sessionId" | "projectId" | "leadId">,
  options: PluginAssignmentOptionsOptions = {},
): Promise<(agentId: string) => IAssignmentOptions> {
  const log = options.log ?? (() => undefined);
  const ms = Math.min(Math.max(1, options.timeoutMs ?? TURN_TOOLS_TIMEOUT_MS), TURN_TOOLS_MAX_TIMEOUT_MS);
  const rows = agentIds.length === 0 ? [] : kernel.root.assignableAgents.list();
  const plugins = kernel.snapshot().plugins;
  const enabled = options.enabled?.() !== false;
  const result = new Map<string, IAssignmentOptions>();
  for (const agentId of agentIds) {
    const merged: { issue?: "optional" | "required"; taskFolder?: "optional" } = {};
    for (const { id, entry, owner } of rows) {
      if (owner === undefined || !mayContribute(plugins.find((plugin) => plugin.id === owner), enabled)) {
        continue;
      }
      if (entry.agents !== undefined && entry.agents !== "*" && !entry.agents.includes(agentId)) {
        continue;
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(TIMED_OUT);
        }, ms);
      });
      try {
        const got = await Promise.race([Promise.resolve().then(() => entry.options({ ...scope, agentId }, controller.signal)), timeout]);
        if (got === TIMED_OUT) {
          log(`plugin:${owner}`, `assignment options "${id}" for "${agentId}" timed out after ${ms} ms`);
        } else {
          fold(merged, pickAssignmentOptions(got));
        }
      } catch (error) {
        log(`plugin:${owner}`, `assignment options "${id}" for "${agentId}" left out: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    result.set(agentId, merged);
  }
  return (agentId) => result.get(agentId) ?? {};
}

export const pluginDelegateOptions = pluginAssignmentOptions;
export type PluginDelegateOptionsOptions = PluginAssignmentOptionsOptions;
