import type { Endpoint, EndpointRef } from "@agent-harness/client-sdk";

// The handover of the engine to an updated one, seen from the app: a flag "a swap is pending" and a way to wait for the new endpoint. The
// supervisor's event (native code) calls `provide`; the bus and the boot screen only read the flag and wait. `provide` also moves the endpoint
// ref, so the SDK client, its sockets and the model client follow without being rebuilt and the screens keep their state.

export type SwapEvent = "pending" | "provided";

export type SwapChannel = {
  /** True from `markPending` until `provide`. */
  pending(): boolean;
  /** The engine said it is about to be replaced (`host.restarting`); a dropped connection is then expected. */
  markPending(): void;
  /** The new endpoint, when `provide` is called; rejects after `timeoutMs`. */
  waitForEndpoint(timeoutMs: number): Promise<Endpoint>;
  /** The updated engine is up: point the client at it, clear the flag, wake the waiters. */
  provide(next: Endpoint): void;
  /** The endpoint the client points at now (the app asks the sidecar for its web bundle there). */
  endpoint?(): Endpoint;
  /** Be told when the flag is set or cleared; the returned function stops it. */
  onChange(listener: (event: SwapEvent) => void): () => void;
};

export type SwapTimers = {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
};

const realTimers: SwapTimers = { setTimeout: (run, ms) => globalThis.setTimeout(run, ms), clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>) };

export function createSwapChannel(ref: EndpointRef, timers: SwapTimers = realTimers): SwapChannel {
  let pending = false;
  const waiters = new Set<(next: Endpoint) => void>();
  const listeners = new Set<(event: SwapEvent) => void>();
  const tell = (event: SwapEvent): void => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  return {
    pending: () => pending,
    endpoint: () => ref.current(),
    markPending() {
      if (!pending) {
        pending = true;
        tell("pending");
      }
    },
    waitForEndpoint: (timeoutMs) =>
      new Promise<Endpoint>((resolve, reject) => {
        const waiter = (next: Endpoint): void => {
          timers.clearTimeout(timer);
          resolve(next);
        };
        const timer = timers.setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`No new endpoint arrived within ${timeoutMs} ms`));
        }, timeoutMs);
        waiters.add(waiter);
      }),
    provide(next) {
      ref.set(next);
      const wasPending = pending;
      pending = false;
      const woken = [...waiters];
      waiters.clear();
      for (const waiter of woken) {
        waiter(ref.current());
      }
      if (wasPending) {
        tell("provided");
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** How long the app shows the restarting screen before it gives up and shows the failure. */
export const RESTARTING_TIMEOUT_MS = 120_000;
