/**
 * In-process wake-up for the event log: a repository that appended events in a unit of work calls `eventsCommitted()`
 * after that unit commits, and every `StoredBus` of this process wakes its readers at once (another process is noticed by
 * the bus's head poll).
 */

import { createHash } from "node:crypto";

const listeners = new Set<() => void>();

/** PostgreSQL cuts a channel name at 63 bytes. */
const MAX_CHANNEL_BYTES = 63;

/**
 * The LISTEN/NOTIFY channel of a store's event log: `ah_events`, or `ah_events_<schema>` for a schema store; a name over 63 bytes
 * is replaced by `ah_events_` and the SHA-1 of the schema. The writer (`MikroEventLog.append`) and the listener of the PostgreSQL
 * driver both call this, so they always agree.
 */
export function eventChannel(schema: string | null | undefined): string {
  if (schema === null || schema === undefined || schema === "") {
    return "ah_events";
  }
  const name = `ah_events_${schema}`;
  if (Buffer.byteLength(name) <= MAX_CHANNEL_BYTES) {
    return name;
  }
  return `ah_events_${createHash("sha1").update(schema).digest("hex")}`;
}

/** Listens for committed event appends; returns the function that stops listening. */
export function onEventsCommitted(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tells every listener that events were committed. A listener that throws does not stop the others. */
export function eventsCommitted(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // a listener must not fail a commit that already happened
    }
  }
}
