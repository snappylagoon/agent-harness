import { expect, test } from "bun:test";

import { FORGE_LOAD, judge, runForgeLoad } from "../../scripts/stress/ForgeLoad";
import type { ForgeLoadResult } from "../../scripts/stress/ForgeLoad";

const fast = { fakeGhMs: 20, durationS: 0.4, stepS: 0.2, sampleMs: 20, sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } as const;

test("with watches, the fake gh children stay within the forge budget", async () => {
  const result = await runForgeLoad({ ...fast, watches: 8 });
  expect(result.childPeak).toBeGreaterThan(0);
  expect(result.childPeak).toBeLessThanOrEqual(FORGE_LOAD.childLimit);
});

test("with no watches, no child starts and no event is published", async () => {
  const result = await runForgeLoad({ ...fast, watches: 0 });
  expect(result).toMatchObject({ childPeak: 0, children: 0, events: 0, queueDepthMax: 0 });
});

const result = (over: Partial<ForgeLoadResult>): ForgeLoadResult => ({ watches: 20, elapsedS: 1, loopLagMaxMs: 10, loopLagP99Ms: 5, queueDepthMax: 0, childPeak: 3, children: 20, events: 20, ...over });

test.each([
  ["within budget", { loopLagMaxMs: 999 }, 0],
  ["lag above the budget", { loopLagMaxMs: 1001 }, 1],
  ["child peak above 4", { childPeak: 5 }, 1],
])("judge: %s", (_label, over, count) => {
  expect(judge(result({ watches: 0, childPeak: 0 }), result(over), 1000)).toHaveLength(count);
});
