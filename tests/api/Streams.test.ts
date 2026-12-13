import { expect, test } from "bun:test";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";

import { ANN } from "./Support";

// An unsubscribe is answered at once, even while the feed waits for the next line of a turn that says nothing.

test("turns.follow ends as soon as the signal aborts, and lets the host's follow go", async () => {
  let released = false;
  const waiting: AsyncIterable<never> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<never>>(() => undefined),
      return: async () => {
        released = true;
        return { done: true, value: undefined };
      },
    }),
  };
  const abort = new AbortController();
  const context = { host: { followTurn: () => waiting }, caller: { caller: ANN, tenant: "default", scopes: ["*"] }, signal: abort.signal } as unknown as CallContext;
  const events = HOST_STREAMS["turns.follow"]!(context, { sessionId: "s", turnId: "t", after: "0", includeDeltas: true });
  const first = events.next();
  setTimeout(() => abort.abort(), 50);
  const started = Date.now();
  expect(await first).toEqual({ done: true, value: undefined });
  expect(Date.now() - started).toBeLessThan(500);
  expect(released).toBe(true);
});
