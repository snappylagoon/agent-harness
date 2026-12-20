import type { Endpoint, EndpointRef } from "@agent-harness/client-sdk";


export type SwapEvent = "pending" | "provided";

export type SwapChannel = {
  pending(): boolean;
  markPending(): void;
  waitForEndpoint(timeoutMs: number): Promise<Endpoint>;
  provide(next: Endpoint): void;
  endpoint?(): Endpoint;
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

export const RESTARTING_TIMEOUT_MS = 120_000;
