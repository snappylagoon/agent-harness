import type { AgentClient } from "@agent-harness/client-sdk";


export interface HubEvent { readonly kind?: unknown; readonly type?: unknown; readonly data?: unknown }
export interface HubListener {
  readonly onEvent: (event: HubEvent) => void;
  readonly onReset?: () => void;
}
export interface EventHub {
  on(prefix: string, listener: HubListener): () => void;
  publish(event: HubEvent): void;
  reset(): void;
}

export function createEventHub(): EventHub {
  const listeners = new Map<HubListener, string>();
  let opened = false;
  return {
    on(prefix, listener) {
      listeners.set(listener, prefix);
      if (opened) listener.onReset?.();
      return () => void listeners.delete(listener);
    },
    publish(event) {
      const type = typeof event.type === "string" ? event.type : "";
      for (const [listener, prefix] of [...listeners]) if (type.startsWith(prefix)) listener.onEvent(event);
    },
    reset() {
      opened = true;
      for (const listener of [...listeners.keys()]) listener.onReset?.();
    },
  };
}

const hubs = new WeakMap<AgentClient, EventHub>();
export function eventHubOf(client: AgentClient): EventHub {
  let hub = hubs.get(client);
  if (hub === undefined) {
    hub = createEventHub();
    hubs.set(client, hub);
  }
  return hub;
}
