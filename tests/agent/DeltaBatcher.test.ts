import { describe, expect, test } from "bun:test";

import { DeltaBatcher } from "@agent-harness/agent/engine/DeltaBatcher";

type Sent = [string, number, string];

const make = (flushMs = 10_000, maxChars = 2048): { batcher: DeltaBatcher; sent: Sent[] } => {
  const sent: Sent[] = [];
  const batcher = new DeltaBatcher(async (kind, index, text) => void sent.push([kind, index, text]), flushMs, maxChars);
  return { batcher, sent };
};

describe("DeltaBatcher", () => {
  test("pieces of one block join into one event, sent at settle", async () => {
    const { batcher, sent } = make();
    for (const piece of ["Hel", "lo", ", ", "world"]) await batcher.add("text", 0, piece);
    expect(sent).toEqual([]);
    await batcher.settle();
    expect(sent).toEqual([["text", 0, "Hello, world"]]);
  });

  test.each([
    { name: "another kind", pieces: [["text", 0, "a"], ["reasoning", 0, "b"], ["text", 0, "c"]] },
    { name: "another index", pieces: [["text", 0, "a"], ["text", 1, "b"], ["text", 1, "c"]] },
  ] as const)("$name starts a new event, and the order stays", async ({ pieces }) => {
    const { batcher, sent } = make();
    for (const [kind, index, text] of pieces) await batcher.add(kind, index, text);
    await batcher.settle();
    expect(sent.length).toBe(pieces.length === 3 && pieces[0]![0] === pieces[1]![0] ? 2 : 3);
    expect(sent.flatMap(([kind, index, text]) => [...text].map(() => `${kind}${index}`))).toEqual(pieces.map(([kind, index]) => `${kind}${index}`));
  });

  test("the size bound sends a batch at once", async () => {
    const { batcher, sent } = make(10_000, 10);
    await batcher.add("text", 0, "12345");
    await batcher.add("text", 0, "67890");
    await batcher.add("text", 0, "x");
    await batcher.settle();
    expect(sent.map(([, , text]) => text)).toEqual(["1234567890", "x"]);
  });

  test("the timer sends a batch while the stream is quiet", async () => {
    const { batcher, sent } = make(15);
    await batcher.add("text", 0, "slow");
    await Bun.sleep(60);
    expect(sent).toEqual([["text", 0, "slow"]]);
    await batcher.close();
  });

  test("a long stream keeps its text and order with far fewer events", async () => {
    const { batcher, sent } = make(10_000, 100);
    const pieces = Array.from({ length: 1000 }, (_, i) => `${i},`);
    for (const piece of pieces) await batcher.add("text", 0, piece);
    await batcher.settle();
    expect(sent.map(([, , text]) => text).join("")).toBe(pieces.join(""));
    expect(sent.length).toBeLessThan(100);
  });

  test("a failed send surfaces at the next call, and later sends are skipped", async () => {
    let calls = 0;
    const batcher = new DeltaBatcher(async () => {
      calls += 1;
      throw new Error("sink broke");
    }, 10_000, 1);
    await batcher.add("text", 0, "a");
    await Bun.sleep(5);
    await expect(batcher.add("text", 0, "b")).rejects.toThrow("sink broke");
    await batcher.close();
    expect(calls).toBe(1);
  });
});
