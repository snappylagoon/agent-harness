import type { AgentClient } from "@agent-harness/client-sdk";

// One `events.subscribe` per window (docs/specs/2026-12-18-native-half-plan.md, n5). The bus owner (`startBusInvalidation`) holds the only stream and hands
// every event to this hub; a feature that wants some event types (notifications, self-edit approvals) listens here instead of opening its own stream, so the
// stream count of a window no longer grows with the features. The hub also tells each listener when the stream (re)opened or had a gap: what it holds may
// be stale then, so it reads again.

export interface HubEvent { readonly kind?: unknown; readonly type?: unknown; readonly data?: unknown }
export interface HubListener {
  /** An event whose type starts with the prefix. */
  readonly onEvent: (event: HubEvent) => void;
  /** The stream opened, reopened or had a gap: read again what the events keep up to date. */
  readonly onReset?: () => void;
}
export interface EventHub {
  /** Listen for the event types that start with `prefix` (for example `notification.`). Returns the function that stops it. */
  on(prefix: string, listener: HubListener): () => void;
  /** The bus owner: one event of the stream. */
  publish(event: HubEvent): void;
  /** The bus owner: the stream (re)opened or had a gap. A listener added after a reset is told at once, so a late mount does not miss the first open. */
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
/** The hub of a client: the bus owner and the features of one window share it. */
export function eventHubOf(client: AgentClient): EventHub {
  let hub = hubs.get(client);
  if (hub === undefined) {
    hub = createEventHub();
    hubs.set(client, hub);
  }
  return hub;
}
