import { expect, test } from "bun:test";

import { WriteRate, checkSize, effectiveLimits } from "@agent-harness/plugin-data";

// The pure budget rules: row and byte ceilings, the manifest over the defaults, and the per-plugin write window.

test("size checks refuse past a ceiling and the manifest wins over the default", () => {
  const cases: readonly [Parameters<typeof effectiveLimits>, { rows: number; bytes: number }, number, number, "rows" | "bytes" | null][] = [
    [[{ max_rows: 2 }, { maxRows: 10 }], { rows: 1, bytes: 0 }, 1, 5, null],
    [[{ max_rows: 2 }, { maxRows: 10 }], { rows: 2, bytes: 0 }, 1, 5, "rows"],
    [[undefined, { maxRows: 2 }], { rows: 2, bytes: 0 }, 1, 5, "rows"],
    [[{ max_bytes: 10 }, {}], { rows: 0, bytes: 8 }, 1, 3, "bytes"],
    [[undefined, {}], { rows: 1e9, bytes: 1e12 }, 1, 1, null],
  ];
  for (const [limits, usage, rows, bytes, what] of cases) {
    expect(checkSize(effectiveLimits(...limits), usage, rows, bytes)?.what ?? null).toBe(what);
  }
});

test("the write window slides by the clock and reports when to retry", () => {
  let now = 0;
  const rate = new WriteRate(() => new Date(now), 2);
  const steps: readonly [number, string, number, number | null][] = [
    [0, "p", 1, null],
    [10_000, "p", 1, null],
    [20_000, "p", 1, 40],
    [20_000, "q", 1, null],
    [61_000, "p", 1, null],
  ];
  for (const [at, plugin, count, retry] of steps) {
    now = at;
    expect(rate.take(plugin, count)?.retryAfterSeconds ?? null).toBe(retry);
  }
});
