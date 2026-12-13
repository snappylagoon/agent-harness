import { describe, expect, test } from "bun:test";

import { cosine, norm, withinTolerance } from "./Vectors";

describe("norm", () => {
  test.each([
    ["a 3-4-5 vector", [3, 4], 5],
    ["a unit vector", [0, 1, 0], 1],
    ["the zero vector", [0, 0], 0],
  ] as const)("%s", (_what, vector, expected) => {
    expect(norm(vector)).toBeCloseTo(expected, 10);
  });
});

describe("cosine", () => {
  test.each([
    ["the same direction", [1, 2], [2, 4], 1],
    ["orthogonal vectors", [1, 0], [0, 1], 0],
    ["opposite vectors", [1, 1], [-1, -1], -1],
  ] as const)("%s", (_what, a, b, expected) => {
    expect(cosine(a, b)).toBeCloseTo(expected, 10);
  });

  test("a zero vector has no direction (NaN)", () => {
    expect(Number.isNaN(cosine([0, 0], [1, 1]))).toBe(true);
  });

  test("vectors of two dimensions are refused", () => {
    expect(() => cosine([1], [1, 2])).toThrow("dimensions differ");
  });
});

describe("withinTolerance", () => {
  test.each([
    ["equal vectors", [1, 2], [1, 2], 1e-3, true],
    ["a difference under the tolerance", [1, 2], [1.0005, 2], 1e-3, true],
    ["a difference over the tolerance", [1, 2], [1.01, 2], 1e-3, false],
    ["two dimensions", [1], [1, 2], 1e-3, false],
  ] as const)("%s", (_what, a, b, tolerance, expected) => {
    expect(withinTolerance(a, b, tolerance)).toBe(expected);
  });
});
