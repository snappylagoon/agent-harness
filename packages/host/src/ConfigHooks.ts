
import type { HookDispatcher } from "@agent-harness/agent";
import type { IClock } from "@agent-harness/core";
import type { IKernel } from "@agent-harness/kernel";
import { ConfigLayer, emitConfigChange } from "@agent-harness/sessions";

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
      }
    });
  });
  return stop;
}
