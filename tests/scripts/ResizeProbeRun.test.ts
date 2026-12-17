import { expect, test } from "bun:test";

import { parseArgs, startExpression } from "../../scripts/ResizeProbeRun";

test("flags have defaults and a port is required", () => {
  expect(parseArgs(["--port", "9333"])).toEqual({ port: 9333, target: "left", distancePx: 200, steps: 60, stepDelayMs: 16, runs: 3 });
  expect(() => parseArgs([])).toThrow("--port");
  expect(() => parseArgs(["--port", "1", "--target", "up"])).toThrow("--target");
});

test("the start expression runs the probe with the options", () => {
  expect(startExpression(parseArgs(["--port", "1", "--target", "dock"]))).toContain('"target":"dock"');
});
