import { describe, expect, test } from "bun:test";

import { linkedSignal } from "@agent-harness/core/LinkedSignal";

describe("linkedSignal", () => {
  test("after 1000 calls the long-lived source holds no listener", () => {
    const source = new AbortController().signal;
    let live = 0;
    const add = source.addEventListener.bind(source);
    const remove = source.removeEventListener.bind(source);
    source.addEventListener = ((...args: Parameters<typeof add>) => (live++, add(...args))) as typeof add;
    source.removeEventListener = ((...args: Parameters<typeof remove>) => (live--, remove(...args))) as typeof remove;
    for (let call = 0; call < 1_000; call++) {
      linkedSignal(source, new AbortController().signal).dispose();
    }
    expect(live).toBe(0);
  });

  test("it aborts with the reason of the first source that aborts", () => {
    const one = new AbortController();
    const two = new AbortController();
    const link = linkedSignal(one.signal, two.signal, undefined);
    two.abort("second");
    expect(link.signal.aborted).toBe(true);
    expect(link.signal.reason).toBe("second");
  });

  test("a source that is already aborted gives an aborted signal", () => {
    expect(linkedSignal(AbortSignal.abort("done")).signal.aborted).toBe(true);
  });
});
