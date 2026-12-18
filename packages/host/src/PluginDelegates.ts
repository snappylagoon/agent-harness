/**
 * The host's part of plugin delegate options (`docs/PLUGIN_CAPABILITIES.md`, "Delegate options"): when a lead's catalog delegates are built,
 * the entries of the kernel's `delegates` registry say what each delegate's tool takes (`issue`, `taskFolder`). Default closed: a plugin without
 * `delegate_options` has no entry. An entry that throws, is too slow or returns junk adds nothing and never fails the turn. Results are folded
 * field by field in install order and nothing can lower what another plugin set. A delegate no plugin spoke for gets the host default.
 */

import { PluginCapability, PluginStatus, PluginTrust, pickDelegateOptions } from "@agent-harness/kernel";
import type { IDelegateOfferScope, IDelegateOptions, IKernel } from "@agent-harness/kernel";

import { TURN_TOOLS_MAX_TIMEOUT_MS, TURN_TOOLS_TIMEOUT_MS } from "./PluginTurnTools";

/** What a delegate takes when no plugin spoke for it: in a project chat an optional issue and task folder, with no project neither. Removed when the bundled plugin owns it. */
export function hostDefaultOptions(scope: Pick<IDelegateOfferScope, "projectId">): IDelegateOptions {
  return scope.projectId === null ? {} : { issue: "optional", taskFolder: "optional" };
}

/** The one predicate of the grant: live, declares `delegate_options`, and under the global kill only bundled. */
export function mayContribute(row: { readonly status: string; readonly capabilities: readonly string[]; readonly trust: string } | undefined, enabled: boolean): boolean {
  if (row === undefined || row.status !== PluginStatus.Active || !row.capabilities.includes(PluginCapability.DelegateOptions)) {
    return false;
  }
  return enabled || row.trust === PluginTrust.Bundled;
}

export interface PluginDelegateOptionsOptions {
  /** Entry timeout in ms; clamped to the hard maximum. */
  readonly timeoutMs?: number;
  /** The global kill (`pluginHooks: false`): with it false only bundled plugins contribute. */
  readonly enabled?: () => boolean;
  /** Told why a plugin's options were left out (`plugin:<id>` and a reason). */
  readonly log?: (source: string, reason: string) => void;
}

const TIMED_OUT = Symbol("timed out");

/** Merge `next` into `into`: issue required > optional, taskFolder optional; nothing lowers a set field. */
function fold(into: { issue?: "optional" | "required"; taskFolder?: "optional" }, next: IDelegateOptions): void {
  if (next.issue === "required" || (next.issue === "optional" && into.issue === undefined)) {
    into.issue = next.issue;
  }
  if (next.taskFolder !== undefined) {
    into.taskFolder = next.taskFolder;
  }
}

/**
 * Ask the plugin entries what each delegate of a lead takes, once per turn start. Returns the synchronous reader of a delegate's options
 * (`{}` for an id not asked about).
 */
export async function pluginDelegateOptions(
  kernel: Pick<IKernel, "root" | "snapshot">,
  delegateIds: readonly string[],
  scope: Pick<IDelegateOfferScope, "sessionId" | "projectId" | "leadId">,
  options: PluginDelegateOptionsOptions = {},
): Promise<(agentId: string) => IDelegateOptions> {
  const log = options.log ?? (() => undefined);
  const ms = Math.min(Math.max(1, options.timeoutMs ?? TURN_TOOLS_TIMEOUT_MS), TURN_TOOLS_MAX_TIMEOUT_MS);
  const rows = delegateIds.length === 0 ? [] : kernel.root.delegates.list();
  const plugins = kernel.snapshot().plugins;
  const enabled = options.enabled?.() !== false;
  const result = new Map<string, IDelegateOptions>();
  for (const agentId of delegateIds) {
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
          log(`plugin:${owner}`, `delegate options "${id}" for "${agentId}" timed out after ${ms} ms`);
        } else {
          fold(merged, pickDelegateOptions(got));
        }
      } catch (error) {
        log(`plugin:${owner}`, `delegate options "${id}" for "${agentId}" left out: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        clearTimeout(timer);
      }
    }
    result.set(agentId, Object.keys(merged).length === 0 ? hostDefaultOptions(scope) : merged);
  }
  return (agentId) => result.get(agentId) ?? {};
}
