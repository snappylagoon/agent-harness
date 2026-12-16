/**
 * In-process wake-up for the event log: a repository that appended events in a unit of work calls `eventsCommitted()`
 * after that unit commits, and every `StoredBus` of this process wakes its readers at once (another process is noticed by
 * the bus's head poll).
 */

const listeners = new Set<() => void>();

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
