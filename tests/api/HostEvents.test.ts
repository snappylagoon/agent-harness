import { describe, expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import { HostLoop } from "@agent-harness/core";
import { METHODS } from "@agent-harness/protocol";
import { HOST_EVENTS_CAP, hostEvents } from "@agent-harness/api/Streams";
import type { StreamItem } from "@agent-harness/api/Streams";


type Listener = (event: unknown) => void;

async function sent(events: readonly unknown[]): Promise<unknown[]> {
  let listener: Listener = () => undefined;
  const abort = new AbortController();
  const host = { onEvent: (next: Listener) => ((listener = next), () => undefined), bus: async () => ({ head: async () => 0 }) };
  const context = { host, caller: { caller: "x", tenant: "default", scopes: ["*"] }, signal: abort.signal } as unknown as CallContext;
  const stream = HOST_STREAMS["host.events"]!(context, {});
  const out: unknown[] = [];
  const reading = (async () => {
    for await (const item of stream) {
      out.push(item.event);
    }
  })();
  await Promise.resolve();
  for (const event of events) {
    listener(event);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  abort.abort();
  await reading;
  return out;
}

describe("host.events", () => {
  test.each(Object.values(HostLoop))("the loop %s is a wire loop", async (loop) => {
    const schema = (METHODS as unknown as Record<string, { stream: { event: { safeParse(v: unknown): { success: boolean } } } }>)["host.events"]!.stream.event;
    expect(schema.safeParse({ kind: "ran", loop }).success).toBe(true);
    expect(await sent([{ kind: "ran", loop, result: 1 }])).toHaveLength(1);
  });

  test("an event the schema refuses is not sent", async () => {
    const original = console.error;
    console.error = () => undefined;
    try {
      expect(await sent([{ kind: "ran", loop: "no_such_loop", result: 1 }])).toEqual([]);
    } finally {
      console.error = original;
    }
  });
});

describe("host.events with a slow consumer", () => {
  test("it holds at most the cap, keeps the newest events and marks the first item lagged", async () => {
    let listener: Listener = () => undefined;
    const host = { onEvent: (next: Listener) => ((listener = next), () => undefined), bus: async () => ({ head: async () => 0 }) };
    const abort = new AbortController();
    const stream = hostEvents(host as never, abort.signal);
    const first = stream.next();
    await Promise.resolve();
    const loop = Object.values(HostLoop)[0];
    for (let index = 0; index < HOST_EVENTS_CAP * 10; index++) {
      listener({ kind: "ran", loop, result: index });
    }
    const items = [(await first).value as StreamItem];
    while (items.length < HOST_EVENTS_CAP) {
      items.push((await stream.next()).value as StreamItem);
    }
    abort.abort();
    expect(items[0]!.lagged).toBe(true);
    expect(items.slice(1).some((item) => item.lagged === true)).toBe(false);
    expect((items.at(-1)!.event as { result: number }).result).toBe(HOST_EVENTS_CAP * 10 - 1);
    expect((items[0]!.event as { result: number }).result).toBe(HOST_EVENTS_CAP * 9);
  });
});
