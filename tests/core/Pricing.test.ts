import { describe, expect, test } from "bun:test";

import {
  AiPricingSchema,
  compareUsd,
  isDecimalUsd,
  parsePricing,
  priceUsage,
  sumUsd,
} from "@agent-harness/core/models/Pricing";
import type { AiPricing, AiPricingUsage } from "@agent-harness/core/models/Pricing";

const MONDAY_NOON = new Date("2026-11-30T12:00:00Z");

function pricing(raw: Record<string, unknown>): AiPricing {
  return parsePricing(raw).pricing;
}

function cost(raw: Record<string, unknown>, usage: AiPricingUsage, at: Date = MONDAY_NOON, discount?: number) {
  return priceUsage(pricing(raw), usage, discount === undefined ? { at } : { at, discount });
}

const BASE = { prompt: "0.0000025", completion: "0.00001" };

describe("parsing a pricing record", () => {
  test("keeps the exact strings and maps the standard's names", () => {
    const { pricing: parsed, skippedOverrides } = parsePricing({
      prompt: "0.0000025",
      completion: "0.00001",
      request: "0",
      image: "0.001",
      image_token: "0.000001",
      image_output: "0.04",
      audio: "0.00003",
      audio_output: "0.00006",
      input_audio_cache: "0.000003",
      input_cache_read: "0.00000025",
      input_cache_write: "0.00000313",
      input_cache_write_1h: "0.000005",
      internal_reasoning: "0.00002",
      web_search: "0.01",
      discount: 0.05,
      overrides: [{ min_prompt_tokens: 200000, prompt: "0.000005" }],
    });
    expect(skippedOverrides).toBe(0);
    expect(parsed.prompt).toBe("0.0000025");
    expect(parsed.imageToken).toBe("0.000001");
    expect(parsed.inputCacheWrite1h).toBe("0.000005");
    expect(parsed.internalReasoning).toBe("0.00002");
    expect(parsed.webSearch).toBe("0.01");
    expect(parsed.discount).toBe(0.05);
    expect(parsed.overrides).toEqual([{ minPromptTokens: 200000, prompt: "0.000005" }]);
  });

  test("a price that is not a plain decimal string is rejected", () => {
    const bad: unknown[] = ["-0.1", "1e-7", "1E5", "0.1e2", " 0.1", "0.1 ", "", ".5", "5.", "abc", "1,5", "+1", "NaN", "Infinity", 0.5, null, "0.1234567890123456789012345"];
    for (const value of bad) {
      expect(() => parsePricing({ prompt: value })).toThrow();
    }
  });

  test("an unknown top-level key, a bad discount, a non-object are rejected", () => {
    expect(() => parsePricing({ prompt: "1", fancy: "1" })).toThrow();
    expect(() => parsePricing({ discount: 1.5 })).toThrow();
    expect(() => parsePricing({ discount: -0.1 })).toThrow();
    expect(() => parsePricing(null)).toThrow();
    expect(() => parsePricing([])).toThrow();
    expect(() => parsePricing({ overrides: "x" })).toThrow();
  });

  test("a malformed override is rejected", () => {
    const bad: Record<string, unknown>[] = [
      { utc_start: 600 },
      { utc_start: 600, utc_end: 600, prompt: "1" },
      { utc_start: 2460, utc_end: 100 },
      { utc_start: 175, utc_end: 100 },
      { utc_days: [] },
      { utc_days: ["funday"] },
      { min_prompt_tokens: -1 },
      { min_prompt_tokens: 1.5 },
      { prompt: "-1" },
    ];
    for (const entry of bad) {
      expect(() => parsePricing({ overrides: [entry] })).toThrow();
    }
  });

  test("an override with an unknown condition is skipped, counted and kept out of the typed list", () => {
    const { pricing: parsed, skippedOverrides } = parsePricing({
      ...BASE,
      overrides: [
        { min_prompt_tokens: 10, prompt: "0.000003" },
        { region: "eu", prompt: "0.000009" },
        { utc_start: 0, utc_end: 600, completion: "0.000005", mystery_condition: true },
      ],
    });
    expect(skippedOverrides).toBe(2);
    expect(parsed.overrides).toHaveLength(1);
    expect(JSON.stringify(parsed)).not.toContain("0.000009");
    // and it never prices anything
    const priced = priceUsage(parsed, { inputTokens: 1_000_000, outputTokens: 0 }, { at: MONDAY_NOON });
    expect(priced.usd).toBe("3");
  });

  test("the schema is strict and a priced list needs no overrides", () => {
    expect(AiPricingSchema.parse({ prompt: "1" }).overrides).toEqual([]);
    expect(() => AiPricingSchema.parse({ prompt: "1", surprise: "1" })).toThrow();
  });
});

describe("base prices", () => {
  const table: { name: string; raw: Record<string, unknown>; usage: AiPricingUsage; usd: string }[] = [
    { name: "$2.50 per million prompt tokens", raw: BASE, usage: { inputTokens: 1_000_000, outputTokens: 0 }, usd: "2.5" },
    { name: "one prompt token", raw: BASE, usage: { inputTokens: 1, outputTokens: 0 }, usd: "0.0000025" },
    { name: "prompt and completion", raw: BASE, usage: { inputTokens: 1000, outputTokens: 500 }, usd: "0.0075" },
    { name: "zero usage is a priced zero", raw: BASE, usage: { inputTokens: 0, outputTokens: 0 }, usd: "0" },
    { name: "a free model", raw: { prompt: "0", completion: "0" }, usage: { inputTokens: 5, outputTokens: 5 }, usd: "0" },
    {
      name: "cache read and write have their own prices",
      raw: { ...BASE, input_cache_read: "0.00000025", input_cache_write: "0.00000313" },
      usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 1000, cacheWriteTokens: 200 },
      usd: "0.001126",
    },
    {
      name: "cache read and write fall back to prompt",
      raw: BASE,
      usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 1000, cacheWriteTokens: 200 },
      usd: "0.00325",
    },
    {
      name: "a 1-hour write at its own price",
      raw: { ...BASE, input_cache_write: "0.000003", input_cache_write_1h: "0.000005" },
      usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 300, cacheWrite1hTokens: 100 },
      usd: "0.0011",
    },
    {
      name: "a 1-hour write falls back to the 5-minute price",
      raw: { ...BASE, input_cache_write: "0.000003" },
      usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 300, cacheWrite1hTokens: 100 },
      usd: "0.0009",
    },
    {
      name: "a 1-hour write falls back to prompt with no write price at all",
      raw: BASE,
      usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 300, cacheWrite1hTokens: 100 },
      usd: "0.00075",
    },
    {
      name: "web searches",
      raw: { ...BASE, web_search: "0.014" },
      usage: { inputTokens: 0, outputTokens: 0, webSearches: 3 },
      usd: "0.042",
    },
    {
      name: "a price per request, once",
      raw: { ...BASE, request: "0.005" },
      usage: { inputTokens: 0, outputTokens: 0 },
      usd: "0.005",
    },
    {
      name: "a price per request, counted",
      raw: { ...BASE, request: "0.005" },
      usage: { inputTokens: 0, outputTokens: 0, requests: 3 },
      usd: "0.015",
    },
    {
      name: "audio in, cached audio, audio out",
      raw: { ...BASE, audio: "0.00003", input_audio_cache: "0.000003", audio_output: "0.00006" },
      usage: { inputTokens: 0, outputTokens: 0, audioInputTokens: 100, audioCacheTokens: 100, audioOutputTokens: 10 },
      usd: "0.0039",
    },
    {
      name: "cached audio falls back to audio",
      raw: { ...BASE, audio: "0.00003" },
      usage: { inputTokens: 0, outputTokens: 0, audioCacheTokens: 100 },
      usd: "0.003",
    },
    {
      name: "images when priced explicitly",
      raw: { ...BASE, image: "0.001", image_output: "0.04", image_token: "0.000002" },
      usage: { inputTokens: 0, outputTokens: 0, images: 2, imagesOutput: 1, imageTokens: 500 },
      usd: "0.043",
    },
  ];
  test.each(table)("$name", ({ raw, usage, usd }) => {
    const priced = cost(raw, usage);
    expect(priced.usd).toBe(usd);
    expect(priced.unpriced).toBe(false);
  });

  test("parts show how the cost was made up, after the discount", () => {
    const priced = cost(
      { ...BASE, input_cache_read: "0.00000025" },
      { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 4000 },
      MONDAY_NOON,
      0.5,
    );
    expect(priced.parts).toEqual({ prompt: "0.00125", input_cache_read: "0.0005", completion: "0.0005" });
    expect(priced.usd).toBe("0.00225");
  });

  test("a fallback is noted, and merged into the part it was billed at", () => {
    const priced = cost(BASE, { inputTokens: 0, outputTokens: 100, cacheReadTokens: 100 });
    expect(priced.parts).toEqual({ prompt: "0.00025", completion: "0.001" });
    expect(priced.notes.some((note) => note.includes("cache read") && note.includes("prompt"))).toBe(true);
  });
});

describe("reasoning tokens", () => {
  test("bill at internal_reasoning when it exists, the rest of the output at completion, never double counted", () => {
    const priced = cost({ ...BASE, internal_reasoning: "0.00002" }, { inputTokens: 0, outputTokens: 1000, reasoningTokens: 400 });
    expect(priced.usd).toBe("0.014");
    expect(priced.parts).toEqual({ completion: "0.006", internal_reasoning: "0.008" });
  });

  test("bill at completion when internal_reasoning is absent: the same as not splitting", () => {
    const split = cost(BASE, { inputTokens: 0, outputTokens: 1000, reasoningTokens: 400 });
    const whole = cost(BASE, { inputTokens: 0, outputTokens: 1000 });
    expect(split.usd).toBe("0.01");
    expect(split.usd).toBe(whole.usd);
    expect(split.parts).toEqual({ completion: "0.01" });
  });

  test("more reasoning than output is clamped and noted", () => {
    const priced = cost({ ...BASE, internal_reasoning: "0.00002" }, { inputTokens: 0, outputTokens: 10, reasoningTokens: 50 });
    expect(priced.usd).toBe("0.0002");
    expect(priced.notes.some((note) => note.includes("exceed"))).toBe(true);
  });
});

describe("overrides", () => {
  const tiered = {
    ...BASE,
    input_cache_read: "0.00000025",
    overrides: [{ min_prompt_tokens: 200000, prompt: "0.000005", completion: "0.000015" }],
  };

  test("min_prompt_tokens: equal does not apply, greater does", () => {
    const equal = cost(tiered, { inputTokens: 200000, outputTokens: 0 });
    expect(equal.usd).toBe("0.5");
    expect(equal.appliedOverrides).toBe(0);
    const greater = cost(tiered, { inputTokens: 200001, outputTokens: 0 });
    expect(greater.usd).toBe("1.000005");
    expect(greater.appliedOverrides).toBe(1);
  });

  test("the threshold is judged on the TOTAL prompt tokens, cache reads and writes included", () => {
    const priced = cost(tiered, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 200000 });
    expect(priced.appliedOverrides).toBe(1);
    // read keeps the base cache price (the override leaves it out), prompt and completion are overridden
    expect(priced.usd).toBe(sumUsd(["0.0005", "0.05", "0.00015"]));
  });

  test("keys an entry leaves out inherit the base price", () => {
    const priced = cost(tiered, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 300000 });
    expect(priced.usd).toBe("0.075");
  });

  test("a window that wraps midnight, half open", () => {
    const night = { ...BASE, overrides: [{ utc_start: 2200, utc_end: 600, prompt: "0.000001" }] };
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    const cases: [string, string, number][] = [
      ["2026-11-30T21:59:00Z", "2.5", 0],
      ["2026-11-30T22:00:00Z", "1", 1],
      ["2026-11-30T23:59:59Z", "1", 1],
      ["2026-12-01T00:00:00Z", "1", 1],
      ["2026-12-01T05:59:59Z", "1", 1],
      ["2026-12-01T06:00:00Z", "2.5", 0],
      ["2026-12-01T12:00:00Z", "2.5", 0],
    ];
    for (const [at, usd, applied] of cases) {
      const priced = cost(night, usage, new Date(at));
      expect([at, priced.usd, priced.appliedOverrides]).toEqual([at, usd, applied]);
    }
  });

  test("a window inside one day, with minutes", () => {
    const day = { ...BASE, overrides: [{ utc_start: 930, utc_end: 1745, prompt: "0.000004" }] };
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(cost(day, usage, new Date("2026-11-30T09:29:00Z")).usd).toBe("2.5");
    expect(cost(day, usage, new Date("2026-11-30T09:30:00Z")).usd).toBe("4");
    expect(cost(day, usage, new Date("2026-11-30T17:44:00Z")).usd).toBe("4");
    expect(cost(day, usage, new Date("2026-11-30T17:45:00Z")).usd).toBe("2.5");
  });

  test("a window ending at 2400 runs to midnight", () => {
    const late = { ...BASE, overrides: [{ utc_start: 1800, utc_end: 2400, prompt: "0.000004" }] };
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(cost(late, usage, new Date("2026-11-30T23:59:00Z")).usd).toBe("4");
    expect(cost(late, usage, new Date("2026-12-01T00:00:00Z")).usd).toBe("2.5");
  });

  test("days: Monday to Sunday, in UTC", () => {
    const weekend = { ...BASE, overrides: [{ utc_days: ["saturday", "sunday"], prompt: "0.000001" }] };
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    const expected: [string, string][] = [
      ["2026-11-30T12:00:00Z", "2.5"], // Monday
      ["2026-12-01T12:00:00Z", "2.5"],
      ["2026-12-02T12:00:00Z", "2.5"],
      ["2026-12-03T12:00:00Z", "2.5"],
      ["2026-12-04T12:00:00Z", "2.5"], // Friday
      ["2026-12-05T12:00:00Z", "1"], // Saturday
      ["2026-12-06T12:00:00Z", "1"], // Sunday
      ["2026-12-06T23:59:00Z", "1"],
      ["2026-12-07T00:00:00Z", "2.5"], // Monday again
    ];
    for (const [at, usd] of expected) {
      expect([at, cost(weekend, usage, new Date(at)).usd]).toEqual([at, usd]);
    }
  });

  test("all conditions must match", () => {
    const both = { ...BASE, overrides: [{ min_prompt_tokens: 100, utc_days: ["monday"], prompt: "0.000001" }] };
    expect(cost(both, { inputTokens: 1_000_000, outputTokens: 0 }).usd).toBe("1");
    expect(cost(both, { inputTokens: 50, outputTokens: 0 }).appliedOverrides).toBe(0);
    expect(cost(both, { inputTokens: 1_000_000, outputTokens: 0 }, new Date("2026-12-01T12:00:00Z")).appliedOverrides).toBe(0);
  });

  test("later entries win per key, earlier ones still supply the keys the later ones leave out", () => {
    const stacked = {
      ...BASE,
      overrides: [
        { min_prompt_tokens: 10, prompt: "0.000003", completion: "0.00002" },
        { min_prompt_tokens: 20, prompt: "0.000004" },
      ],
    };
    const priced = cost(stacked, { inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(priced.appliedOverrides).toBe(2);
    expect(priced.usd).toBe("24");
    const first = cost(stacked, { inputTokens: 15, outputTokens: 0 });
    expect(first.appliedOverrides).toBe(1);
  });

  test("an override with no condition always applies", () => {
    expect(cost({ ...BASE, overrides: [{ prompt: "0.000001" }] }, { inputTokens: 1_000_000, outputTokens: 0 }).usd).toBe("1");
  });
});

describe("discount", () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
  const table: [number, string][] = [
    [0, "12.5"],
    [0.05, "11.875"],
    [0.1, "11.25"],
    [0.5, "6.25"],
    [0.7, "3.75"],
    [1, "0"],
  ];
  test.each(table)("discount %p", (discount, usd) => {
    expect(cost(BASE, usage, MONDAY_NOON, discount).usd).toBe(usd);
    expect(cost({ ...BASE, discount }, usage).usd).toBe(usd);
  });

  test("the option replaces the list's own discount, it does not stack", () => {
    expect(cost({ ...BASE, discount: 0.5 }, usage, MONDAY_NOON, 0).usd).toBe("12.5");
  });

  test("a float discount is read as the decimal it prints as: no float error", () => {
    // 0.07 * 100 is 7.000000000000001 in floats; here the cost of 100 units of 1 USD at 7% is exactly 93
    const priced = cost({ prompt: "1", completion: "0" }, { inputTokens: 100, outputTokens: 0 }, MONDAY_NOON, 0.07);
    expect(priced.usd).toBe("93");
    expect(cost({ prompt: "1" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 0.000001).usd).toBe("0.999999");
    expect(cost({ prompt: "1" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 1e-7).usd).toBe("0.9999999");
  });

  test("an out-of-range discount throws", () => {
    for (const discount of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => cost(BASE, usage, MONDAY_NOON, discount)).toThrow(RangeError);
    }
  });
});

describe("unpriced", () => {
  test("no pricing at all, even for a usage of zero", () => {
    for (const usage of [{ inputTokens: 0, outputTokens: 0 }, { inputTokens: 10, outputTokens: 10 }]) {
      const priced = priceUsage(undefined, usage, { at: MONDAY_NOON });
      expect(priced).toMatchObject({ usd: null, unpriced: true, appliedOverrides: 0 });
      expect(priced.notes.length).toBeGreaterThan(0);
    }
  });

  test("a list with no keys prices nothing", () => {
    const priced = priceUsage(pricing({}), { inputTokens: 5, outputTokens: 0 }, { at: MONDAY_NOON });
    expect(priced).toMatchObject({ usd: null, unpriced: true });
  });

  test("a needed price that is absent with no fallback", () => {
    const audio = cost(BASE, { inputTokens: 0, outputTokens: 0, audioInputTokens: 10 });
    expect(audio).toMatchObject({ usd: null, unpriced: true });
    const audioOut = cost({ ...BASE, audio: "0.00003" }, { inputTokens: 0, outputTokens: 0, audioOutputTokens: 10 });
    expect(audioOut).toMatchObject({ usd: null, unpriced: true });
    const images = cost(BASE, { inputTokens: 0, outputTokens: 0, images: 1, imagesOutput: 1, imageTokens: 1 });
    expect(images).toMatchObject({ usd: null, unpriced: true });
    const searches = cost(BASE, { inputTokens: 0, outputTokens: 0, webSearches: 1 });
    expect(searches).toMatchObject({ usd: null, unpriced: true });
    expect(searches.notes.join(" ")).toContain("web searches");
  });

  test("an image price is never taken from the prompt price", () => {
    expect(cost(BASE, { inputTokens: 0, outputTokens: 0, images: 4 }).unpriced).toBe(true);
  });

  test("partly priced: usd is the priced part, unpriced is true", () => {
    const priced = cost(BASE, { inputTokens: 1_000_000, outputTokens: 0, webSearches: 2 });
    expect(priced.unpriced).toBe(true);
    expect(priced.usd).toBe("2.5");
    expect(priced.parts).toEqual({ prompt: "2.5" });
  });

  test("a part with no tokens needs no price", () => {
    expect(cost({ prompt: "1" }, { inputTokens: 3, outputTokens: 0 }).unpriced).toBe(false);
  });

  test("bad counts throw", () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => cost(BASE, { inputTokens: bad, outputTokens: 0 })).toThrow(RangeError);
    }
  });
});

describe("large and tiny values", () => {
  test("a billion tokens at a few prices, exactly", () => {
    const priced = cost(
      { prompt: "0.0000025", completion: "0.00001", input_cache_read: "0.00000025" },
      { inputTokens: 1_000_000_000, outputTokens: 1_000_000_000, cacheReadTokens: 1_000_000_000 },
    );
    expect(priced.usd).toBe("12750");
  });

  test("the largest safe counts do not overflow or lose a digit", () => {
    const priced = cost({ prompt: "0.000000000000000001" }, { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 });
    expect(priced.usd).toBe("0.009007199254740991");
  });

  test("a tiny price is never lost", () => {
    const one = cost({ prompt: "0.0000000001" }, { inputTokens: 1, outputTokens: 0 });
    expect(one.usd).toBe("0.0000000001");
    const many = cost({ prompt: "0.0000000001" }, { inputTokens: 123_456_789, outputTokens: 0 });
    expect(many.usd).toBe("0.0123456789");
  });

  test("rounding is half up at the 18th place", () => {
    // 5 * 1e-24 = 5e-24: half of 1e-18 is 5e-19; use a 24-place price and the discount to land on the boundary
    const tie = cost({ prompt: "0.000000000000000005" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 0.5);
    expect(tie.usd).toBe("0.000000000000000003"); // 2.5e-18 rounds half up
    const below = cost({ prompt: "0.000000000000000004" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 0.7);
    expect(below.usd).toBe("0.000000000000000001"); // 1.2e-18
    const just = cost({ prompt: "0.000000000000000003" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 0.5);
    expect(just.usd).toBe("0.000000000000000002"); // 1.5e-18 rounds up
    const fine = cost({ prompt: "0.000000000000000001499999" }, { inputTokens: 1, outputTokens: 0 });
    expect(fine.usd).toBe("0.000000000000000001");
    const upper = cost({ prompt: "0.000000000000000001500000" }, { inputTokens: 1, outputTokens: 0 });
    expect(upper.usd).toBe("0.000000000000000002");
  });

  test("a nonzero cost that would round to zero is reported as the smallest unit, with a note", () => {
    const tiny = cost({ prompt: "0.000000000000000000000001" }, { inputTokens: 1, outputTokens: 0 });
    expect(tiny.usd).toBe("0.000000000000000001");
    expect(tiny.notes.some((note) => note.includes("smallest unit"))).toBe(true);
    const free = cost({ prompt: "0" }, { inputTokens: 1, outputTokens: 0 });
    expect(free.usd).toBe("0");
    expect(free.notes).toEqual([]);
    const discounted = cost({ prompt: "1" }, { inputTokens: 1, outputTokens: 0 }, MONDAY_NOON, 1);
    expect(discounted.usd).toBe("0");
  });
});

describe("sums and comparisons", () => {
  test("exact where floats are not", () => {
    expect(sumUsd(["0.1", "0.2"])).toBe("0.3");
    expect(sumUsd([])).toBe("0");
    expect(sumUsd(["1", "0.000000000000000001"])).toBe("1.000000000000000001");
    expect(sumUsd(["0.0000000001", "0.0000000001", "0.0000000001"])).toBe("0.0000000003");
  });

  test("is associative and order free", () => {
    const random = prng(7);
    for (let round = 0; round < 100; round += 1) {
      const values = Array.from({ length: 6 }, () => randomUsd(random));
      const all = sumUsd(values);
      expect(sumUsd([...values].reverse())).toBe(all);
      expect(sumUsd([sumUsd(values.slice(0, 2)), sumUsd(values.slice(2))])).toBe(all);
      expect(sumUsd([sumUsd(values.slice(0, 4)), values[4] ?? "0", values[5] ?? "0"])).toBe(all);
    }
  });

  test("rejects what is not a decimal", () => {
    for (const bad of ["-1", "1e3", "", "abc", " 1", "1."]) {
      expect(() => sumUsd(["1", bad])).toThrow(RangeError);
    }
  });

  test("isDecimalUsd and compareUsd", () => {
    expect(isDecimalUsd("0")).toBe(true);
    expect(isDecimalUsd("12.5")).toBe(true);
    expect(isDecimalUsd("0.000000000000000001")).toBe(true);
    for (const bad of ["-1", "1e3", "", "1.", ".5", 5, null, undefined]) {
      expect(isDecimalUsd(bad)).toBe(false);
    }
    expect(compareUsd("0.1", "0.10")).toBe(0);
    expect(compareUsd("0.09", "0.1")).toBe(-1);
    expect(compareUsd("10", "9.999999999999999999")).toBe(1);
    expect(() => compareUsd("x", "1")).toThrow(RangeError);
  });

  test("a priced cost is always a decimal USD string that the sum accepts", () => {
    const priced = cost({ ...BASE, discount: 0.3 }, { inputTokens: 12345, outputTokens: 6789 });
    expect(isDecimalUsd(priced.usd)).toBe(true);
    expect(sumUsd([priced.usd ?? "", priced.usd ?? ""])).toBe(sumUsd([priced.usd ?? "", priced.usd ?? ""]));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Property style: random lists and usages against an independent slow reference.

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(random: () => number, below: number): number {
  return Math.floor(random() * below);
}

function randomUsd(random: () => number): string {
  const places = pick(random, 19);
  const whole = pick(random, 1000);
  const fraction = Array.from({ length: places }, () => String(pick(random, 10))).join("");
  return fraction === "" ? String(whole) : `${whole}.${fraction}`;
}

function randomPrice(random: () => number): string {
  const places = 1 + pick(random, 12);
  const digits = Array.from({ length: places }, () => String(pick(random, 10))).join("");
  return `0.${digits}`;
}

/** A price as an exact fraction of 10^24, by digit arithmetic written out separately from the module. */
function fraction24(price: string): bigint {
  const [whole, frac = ""] = price.split(".");
  return BigInt(`${whole}${frac.padEnd(24, "0")}`);
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

type Case = { raw: Record<string, unknown>; usage: AiPricingUsage; at: Date; discount: number };

function randomCase(random: () => number): Case {
  const raw: Record<string, unknown> = { prompt: randomPrice(random), completion: randomPrice(random) };
  for (const key of ["input_cache_read", "input_cache_write", "input_cache_write_1h", "internal_reasoning", "audio", "audio_output", "input_audio_cache"]) {
    if (random() < 0.5) {
      raw[key] = randomPrice(random);
    }
  }
  if (random() < 0.4) {
    raw["web_search"] = randomPrice(random);
  }
  const overrides: Record<string, unknown>[] = [];
  for (let index = pick(random, 4); index > 0; index -= 1) {
    const entry: Record<string, unknown> = {};
    if (random() < 0.7) {
      entry["min_prompt_tokens"] = pick(random, 2000);
    }
    if (random() < 0.4) {
      const start = pick(random, 24) * 100 + pick(random, 60);
      let end = pick(random, 24) * 100 + pick(random, 60);
      if (end === start) {
        end = (start + 100) % 2400;
      }
      entry["utc_start"] = start;
      entry["utc_end"] = end;
    }
    if (random() < 0.3) {
      entry["utc_days"] = WEEKDAYS.filter(() => random() < 0.5).concat("sunday");
    }
    for (const key of ["prompt", "completion", "input_cache_read", "input_cache_write", "input_cache_write_1h", "audio", "input_audio_cache"]) {
      if (random() < 0.3) {
        entry[key] = randomPrice(random);
      }
    }
    overrides.push(entry);
  }
  raw["overrides"] = overrides;
  const cacheWrite = pick(random, 500);
  const output = pick(random, 3000);
  const usage: AiPricingUsage = {
    inputTokens: pick(random, 3000),
    outputTokens: output,
    cacheReadTokens: pick(random, 3000),
    cacheWriteTokens: cacheWrite,
    cacheWrite1hTokens: pick(random, cacheWrite + 1),
    reasoningTokens: pick(random, output + 1),
    audioInputTokens: random() < 0.3 ? pick(random, 100) : 0,
    audioCacheTokens: random() < 0.3 ? pick(random, 100) : 0,
    audioOutputTokens: random() < 0.3 ? pick(random, 100) : 0,
    webSearches: random() < 0.3 ? pick(random, 5) : 0,
  };
  const discounts = [0, 0.05, 0.1, 0.25, 0.333, 0.5, 0.9, 1];
  return {
    raw,
    usage,
    at: new Date(Date.UTC(2026, 10, 30 + pick(random, 7), pick(random, 24), pick(random, 60))),
    discount: discounts[pick(random, discounts.length)] ?? 0,
  };
}

type Slow = { total: bigint; unpriced: boolean; priced: boolean; applied: number };

/** The reference: the rules of the plan, written naively, in rational form (numerator over 10^24 * 10^places). */
function slowReference(testCase: Case): Slow {
  const { raw, usage, at, discount } = testCase;
  const u = (value: number | undefined): bigint => BigInt(value ?? 0);
  const prompt = u(usage.inputTokens) + u(usage.cacheReadTokens) + u(usage.cacheWriteTokens) + u(usage.audioInputTokens) + u(usage.audioCacheTokens);
  const price: Record<string, string> = {};
  for (const key of Object.keys(raw)) {
    if (key !== "overrides") {
      price[key] = raw[key] as string;
    }
  }
  let applied = 0;
  for (const entry of raw["overrides"] as Record<string, unknown>[]) {
    let ok = true;
    if (entry["min_prompt_tokens"] !== undefined && !(prompt > BigInt(entry["min_prompt_tokens"] as number))) {
      ok = false;
    }
    if (entry["utc_start"] !== undefined) {
      const start = entry["utc_start"] as number;
      const end = entry["utc_end"] as number;
      const now = at.getUTCHours() * 100 + at.getUTCMinutes();
      const inside = start < end ? start <= now && now < end : now >= start || now < end;
      ok = ok && inside;
    }
    if (entry["utc_days"] !== undefined) {
      const name = WEEKDAYS[(at.getUTCDay() + 6) % 7] ?? "";
      ok = ok && (entry["utc_days"] as string[]).includes(name);
    }
    if (ok) {
      applied += 1;
      for (const [key, value] of Object.entries(entry)) {
        if (typeof value === "string") {
          price[key] = value;
        }
      }
    }
  }
  const output = u(usage.outputTokens);
  const reasoning = u(usage.reasoningTokens);
  const write1h = u(usage.cacheWrite1hTokens);
  const first = (...keys: string[]): string | undefined => keys.map((key) => price[key]).find((value) => value !== undefined);
  const items: [bigint, string | undefined][] = [
    [u(usage.inputTokens), first("prompt")],
    [u(usage.cacheReadTokens), first("input_cache_read", "prompt")],
    [u(usage.cacheWriteTokens) - write1h, first("input_cache_write", "prompt")],
    [write1h, first("input_cache_write_1h", "input_cache_write", "prompt")],
    [output - reasoning, first("completion")],
    [reasoning, first("internal_reasoning", "completion")],
    [u(usage.audioInputTokens), first("audio")],
    [u(usage.audioCacheTokens), first("input_audio_cache", "audio")],
    [u(usage.audioOutputTokens), first("audio_output")],
    [u(usage.webSearches), first("web_search")],
  ];
  let total = 0n;
  let unpriced = false;
  let priced = false;
  for (const [tokens, unit] of items) {
    if (tokens === 0n) {
      continue;
    }
    if (unit === undefined) {
      unpriced = true;
    } else {
      priced = true;
      total += tokens * fraction24(unit);
    }
  }
  return { total, unpriced, priced, applied };
}

/** Half-up rounding of total * (1 - discount) at 18 places, with the discount given as an integer over 1000. */
function slowRender(total: bigint, discountThousandths: bigint): string {
  const numerator = total * (1000n - discountThousandths);
  const divisor = 10n ** 6n * 1000n;
  let units = numerator / divisor;
  if ((numerator % divisor) * 2n >= divisor) {
    units += 1n;
  }
  if (units === 0n && numerator > 0n) {
    units = 1n;
  }
  const digits = units.toString().padStart(19, "0");
  const whole = digits.slice(0, -18);
  const frac = digits.slice(-18).replace(/0+$/, "");
  return frac === "" ? whole : `${whole}.${frac}`;
}

describe("against an independent reference", () => {
  test("a few hundred random lists, usages, times and discounts", () => {
    const random = prng(20261201);
    let withOverrides = 0;
    let partlyUnpriced = 0;
    for (let round = 0; round < 400; round += 1) {
      const testCase = randomCase(random);
      const priced = priceUsage(pricing(testCase.raw), testCase.usage, { at: testCase.at, discount: testCase.discount });
      const slow = slowReference(testCase);
      const thousandths = BigInt(Math.round(testCase.discount * 1000));
      expect(priced.appliedOverrides).toBe(slow.applied);
      expect(priced.unpriced).toBe(slow.unpriced);
      if (slow.applied > 0) {
        withOverrides += 1;
      }
      if (slow.unpriced) {
        partlyUnpriced += 1;
      }
      if (!slow.priced && slow.unpriced) {
        expect(priced.usd).toBeNull();
      } else {
        expect(priced.usd).toBe(slowRender(slow.total, thousandths));
      }
    }
    expect(withOverrides).toBeGreaterThan(40);
    expect(partlyUnpriced).toBeGreaterThan(0);
  });

  test("the discount is monotonic and a cost never exceeds the undiscounted one", () => {
    const random = prng(99);
    for (let round = 0; round < 100; round += 1) {
      const testCase = randomCase(random);
      const list = pricing(testCase.raw);
      const none = priceUsage(list, testCase.usage, { at: testCase.at, discount: 0 }).usd;
      const some = priceUsage(list, testCase.usage, { at: testCase.at, discount: 0.4 }).usd;
      if (none !== null && some !== null) {
        expect(compareUsd(some, none)).toBeLessThanOrEqual(0);
      }
    }
  });

  test("the sum of two calls' costs is exactly the cost of the summed usage when prices have at most 18 places and no tier changes", () => {
    const random = prng(5);
    for (let round = 0; round < 100; round += 1) {
      const raw = { prompt: randomPrice(random), completion: randomPrice(random) };
      const a = { inputTokens: pick(random, 1e6), outputTokens: pick(random, 1e6) };
      const b = { inputTokens: pick(random, 1e6), outputTokens: pick(random, 1e6) };
      const list = pricing(raw);
      const at = { at: MONDAY_NOON };
      const separate = sumUsd([priceUsage(list, a, at).usd ?? "", priceUsage(list, b, at).usd ?? ""]);
      const together = priceUsage(list, { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens }, at).usd ?? "";
      expect(separate).toBe(together);
    }
  });
});
