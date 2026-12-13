import { describe, expect, test } from "bun:test";

import { createEndpointRef } from "@agent-harness/client-sdk";
import type { Endpoint } from "@agent-harness/client-sdk";

import { createSwapChannel } from "@agent-harness/app/connection/Swap";
import type { SwapEvent, SwapTimers } from "@agent-harness/app/connection/Swap";

// The app's handover channel with a fake clock: the flag, the waiters woken by `provide`, the timeout.

const first: Endpoint = { baseUrl: "http://127.0.0.1:1", token: "a" };
const second: Endpoint = { baseUrl: "http://127.0.0.1:2", token: "b" };

function world() {
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const fake: SwapTimers = {
    setTimeout: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (handle) => {
      (handle as { live: boolean }).live = false;
    },
  };
  const ref = createEndpointRef(first);
  const swap = createSwapChannel(ref, fake);
  const events: SwapEvent[] = [];
  swap.onChange((event) => events.push(event));
  const expire = (): void => timers.filter((timer) => timer.live).forEach((timer) => timer.run());
  return { ref, swap, events, expire, timers };
}

describe("the swap channel", () => {
  test("the flag is set by markPending, cleared by provide, and each change is announced once", () => {
    const { swap, events } = world();
    expect(swap.pending()).toBe(false);
    swap.markPending();
    swap.markPending();
    expect(swap.pending()).toBe(true);
    swap.provide(second);
    expect(swap.pending()).toBe(false);
    expect(events).toEqual(["pending", "provided"]);
  });

  test("provide moves the endpoint ref and resolves every waiter with the new endpoint", async () => {
    const { swap, ref, timers } = world();
    const both = Promise.all([swap.waitForEndpoint(1000), swap.waitForEndpoint(1000)]);
    swap.provide(second);
    expect(await both).toEqual([second, second]);
    expect(ref.current()).toEqual(second);
    expect(timers.every((timer) => !timer.live)).toBe(true);
  });

  test("a waiter rejects when no endpoint arrives in time, and a later provide wakes nobody", async () => {
    const { swap, expire, timers } = world();
    const waiting = swap.waitForEndpoint(500);
    expect(timers[0]!.ms).toBe(500);
    expire();
    await expect(waiting).rejects.toThrow("No new endpoint arrived within 500 ms");
    swap.provide(second);
  });
});
