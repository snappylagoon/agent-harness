import { describe, expect, test } from "bun:test";

import { RateLimiter, modelAllowed } from "@agent-harness/host/ModelApiLimits";

// The pure limit helpers of the model API seam: the token bucket and the allowed-model patterns.

describe("RateLimiter", () => {
  test("a bucket of N lets N calls pass, then refuses with the seconds until one would", () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    expect([1, 2, 3].map(() => limiter.take("t1", 3).allowed)).toEqual([true, true, true]);
    expect(limiter.take("t1", 3)).toEqual({ allowed: false, retryAfterSeconds: 20 });
    now += 20_000;
    expect(limiter.take("t1", 3).allowed).toBe(true);
    expect(limiter.take("t1", 3).allowed).toBe(false);
  });

  test("a key has its own bucket, and forget gives it a full one", () => {
    const limiter = new RateLimiter(() => 0);
    expect(limiter.take("a", 1).allowed).toBe(true);
    expect(limiter.take("a", 1).allowed).toBe(false);
    expect(limiter.take("b", 1).allowed).toBe(true);
    limiter.forget("a");
    expect(limiter.take("a", 1).allowed).toBe(true);
  });

  test("the bucket never holds more than a minute's worth", () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    limiter.take("a", 2);
    now += 3_600_000;
    expect([limiter.take("a", 2).allowed, limiter.take("a", 2).allowed, limiter.take("a", 2).allowed]).toEqual([true, true, false]);
  });
});

describe("modelAllowed", () => {
  test.each([
    ["null: any model", null, "anthropic/claude-sonnet", true],
    ["an exact id", ["openai/gpt-5"], "openai/gpt-5", true],
    ["an exact id, another model", ["openai/gpt-5"], "openai/gpt-5-mini", false],
    ["a vendor pattern", ["anthropic/*"], "anthropic/claude-sonnet", true],
    ["a vendor pattern, another vendor", ["anthropic/*"], "openai/gpt-5", false],
    ["a pattern in the middle", ["*/claude-*-4"], "anthropic/claude-sonnet-4", true],
    ["an empty list allows nothing", [], "openai/gpt-5", false],
  ])("%s", (_name, patterns, model, expected) => {
    expect(modelAllowed(patterns as string[] | null, model)).toBe(expected);
  });
});
