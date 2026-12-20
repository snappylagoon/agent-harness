
import { HookKind, HookFailure } from "@agent-harness/agent";
import type { HookDispatcher, HookHandler, HookInput } from "@agent-harness/agent";
import { PluginTrust, scopeLookups } from "@agent-harness/kernel";
import type { IHookEntry, IHookLookupSource, IKernel, IRegistryChange } from "@agent-harness/kernel";

const REGISTRY = "hooks";

export function hookInputOf(id: string, entry: IHookEntry, lookups?: { source: IHookLookupSource; kernel: IKernel; owner: string }): HookInput {
  return {
    id,
    event: entry.event,
    kind: entry.kind === "gate" ? HookKind.Gate : HookKind.Observe,
    ...(entry.matcher === undefined ? {} : { matcher: entry.matcher }),
    handler: (lookups === undefined ? entry.handler : withLookups(entry, lookups)) as unknown as HookHandler,
    ...(entry.timeoutMs === undefined ? {} : { timeoutMs: entry.timeoutMs }),
    failure: entry.failure === "closed" ? HookFailure.Closed : HookFailure.Open,
  };
}

function withLookups(entry: IHookEntry, { source, kernel, owner }: { source: IHookLookupSource; kernel: IKernel; owner: string }): IHookEntry["handler"] {
  return (payload, call) => {
    const lookups = scopeLookups(source, kernel.lookupGuard(owner), { tenant: String(payload["tenant"] ?? ""), sessionId: String(payload["session_id"] ?? "") });
    return entry.handler(payload, { ...call, lookups });
  };
}

export function mountPluginHooks(kernel: IKernel, dispatcher: HookDispatcher, enabled: () => boolean, lookups?: IHookLookupSource): () => void {
  const trusted = (owner: string): boolean => kernel.snapshot().plugins.find((row) => row.id === owner)?.trust === PluginTrust.Bundled;
  const live = new Map<string, string>();
  const sync = (): void => {
    const rows = kernel.root.hooks.list();
    const ids = new Set(rows.map((row) => row.id));
    for (const [id, owner] of [...live]) {
      if (!ids.has(id)) {
        live.delete(id);
        dispatcher.unregister(id);
        if (![...live.values()].includes(owner)) {
          dispatcher.unregisterPlugin(owner);
        }
      }
    }
    for (const { id, entry, owner } of rows) {
      if (live.has(id) || owner === undefined || (!enabled() && !trusted(owner))) {
        continue;
      }
      try {
        dispatcher.registerPlugin(owner, hookInputOf(id, entry, lookups === undefined ? undefined : { source: lookups, kernel, owner }));
        live.set(id, owner);
      } catch {
      }
    }
  };
  sync();
  const stop = kernel.root.on("registry/changed", (change: IRegistryChange) => {
    if (change.registry === REGISTRY) {
      sync();
    }
  });
  return () => {
    stop();
    for (const [id, owner] of live) {
      dispatcher.unregister(id);
      dispatcher.unregisterPlugin(owner);
    }
    live.clear();
  };
}
