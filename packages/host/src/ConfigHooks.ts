/**
 * The host's part of `config_change` (`docs/HOOKS.md`): the kernel's plugin registries are the deployment's, so only the host
 * knows them. Every `registry/changed` becomes a `config_change` of the `plugin_registry` layer. A plugin reload removes and adds
 * many entries in one go, so the changes of one registry in one tick come together in ONE emission. The keys are
 * `<registry>.<entry id>`, never an entry's value.
 */

import type { HookDispatcher } from "@agent-harness/agent";
import type { IClock } from "@agent-harness/core";
import type { IKernel } from "@agent-harness/kernel";
import { ConfigLayer, emitConfigChange } from "@agent-harness/sessions";

/** Forward the registry changes of `kernel` to `hooks`; returns what stops it. Does nothing without hooks. */
export function forwardRegistryChanges(
  kernel: IKernel,
  hooks: HookDispatcher | null,
  at: { readonly clock: IClock; readonly tenant: () => string },
): () => void {
  if (hooks === null) {
    return () => undefined;
  }
  const pending = new Map<string, Set<string>>();
  const stop = kernel.root.on("registry/changed", (change) => {
    const queued = pending.get(change.registry);
    if (queued !== undefined) {
      queued.add(`${change.registry}.${change.id}`);
      return;
    }
    pending.set(change.registry, new Set([`${change.registry}.${change.id}`]));
    queueMicrotask(() => {
      const keys = [...(pending.get(change.registry) ?? [])].sort();
      pending.delete(change.registry);
      try {
        emitConfigChange(
          { hooks, clock: at.clock },
          { layer: ConfigLayer.PluginRegistry, targetId: change.registry, keys, tenant: at.tenant() },
        );
      } catch {
        // an observe hook never fails the host
      }
    });
  });
  return stop;
}
