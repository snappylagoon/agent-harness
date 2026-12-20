
import { createHash } from "node:crypto";

const listeners = new Set<() => void>();

const MAX_CHANNEL_BYTES = 63;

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

export function onEventsCommitted(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function eventsCommitted(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
    }
  }
}
