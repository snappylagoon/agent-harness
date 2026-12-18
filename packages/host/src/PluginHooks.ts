/**
 * The host's part of plugin hooks (`docs/HOOKS.md`, `docs/PLUGIN_CAPABILITIES.md`): the kernel's `hooks` registry holds what plugins
 * register with `registerHook`; this keeps the host's one dispatcher in step with it. An entry added becomes a plugin hook of its
 * owner (it runs after the built-ins); an entry removed (an unmount, a disable, a reload) leaves the dispatcher, and when the plugin has
 * no entry left its budget and breaker go with it. Install order is the registry's order.
 */

import { HookKind, HookFailure } from "@agent-harness/agent";
import type { HookDispatcher, HookHandler, HookInput } from "@agent-harness/agent";
import { PluginTrust, scopeLookups } from "@agent-harness/kernel";
import type { IHookEntry, IHookLookupSource, IKernel, IRegistryChange } from "@agent-harness/kernel";

const REGISTRY = "hooks";

/** The input a plugin's registry entry makes on the dispatcher. `builtin` is never set: only the host mints that. */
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

/** The entry handler with `call.lookups`: read-only, pinned to the payload's tenant and session, and checked against the owner's grant at each call. */
function withLookups(entry: IHookEntry, { source, kernel, owner }: { source: IHookLookupSource; kernel: IKernel; owner: string }): IHookEntry["handler"] {
  return (payload, call) => {
    const lookups = scopeLookups(source, kernel.lookupGuard(owner), { tenant: String(payload["tenant"] ?? ""), sessionId: String(payload["session_id"] ?? "") });
    return entry.handler(payload, { ...call, lookups });
  };
}

/**
 * Follow the `hooks` registry of `kernel` with `dispatcher`; returns what stops it. With `enabled()` false (the global kill, option
 * `pluginHooks: false`) no hook of a plugin that is not bundled is registered, now or later.
 */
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
        // a hook the dispatcher refuses (an id off its prefix) never runs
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
