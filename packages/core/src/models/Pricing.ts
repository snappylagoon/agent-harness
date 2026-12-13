import { z } from "zod";

/**
 * What a call cost: a model's price list, a call's usage and the time give a decimal string of USD. See docs/PRICING.md.
 *
 * Pure and exact. No floating point touches money: a price is a decimal string, parsed into a BigInt scaled by 10^24;
 * a token count is an integer; their product is exact. The only rounding is the last step (`OUTPUT_SCALE`).
 */

/** Decimal places the prices are held at (a price with more places is rejected). */
export const PRICE_SCALE = 24;
/**
 * Decimal places a cost is rendered at, half up. It is the scale of `AiDecimal` (`agent/records/Money`, 18), so the
 * record layer adds our strings without losing a digit.
 */
export const OUTPUT_SCALE = 18;

const PRICE_FACTOR = 10n ** BigInt(PRICE_SCALE);
const ROUND_FACTOR = 10n ** BigInt(PRICE_SCALE - OUTPUT_SCALE);
const SMALLEST_UNIT = `0.${"0".repeat(OUTPUT_SCALE - 1)}1`;

const PRICE_PATTERN = /^\d{1,15}(?:\.\d{1,24})?$/;
const SUM_PATTERN = /^\d{1,30}(?:\.\d{1,24})?$/;

/** A price: a plain non-negative decimal string (no sign, no exponent, no spaces), up to 24 decimal places. */
export const AiPriceSchema = z.string().regex(PRICE_PATTERN, "a plain non-negative decimal string such as 0.0000025");

/** Whether `value` is a plain non-negative decimal string of USD (`"0"`, `"12.5"`, `"0.0000025"`). */
export function isDecimalUsd(value: unknown): value is string {
  return typeof value === "string" && SUM_PATTERN.test(value);
}

export const AI_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type AiWeekday = (typeof AI_WEEKDAYS)[number];

function isClock(value: number, allowMidnightEnd: boolean): boolean {
  if (!Number.isInteger(value) || value < 0) {
    return false;
  }
  if (allowMidnightEnd && value === 2400) {
    return true;
  }
  return value % 100 <= 59 && Math.floor(value / 100) <= 23;
}

/** The prices an override can replace. */
const OVERRIDE_PRICES = {
  prompt: AiPriceSchema.optional(),
  completion: AiPriceSchema.optional(),
  audio: AiPriceSchema.optional(),
  inputAudioCache: AiPriceSchema.optional(),
  inputCacheRead: AiPriceSchema.optional(),
  inputCacheWrite: AiPriceSchema.optional(),
  inputCacheWrite1h: AiPriceSchema.optional(),
};

/**
 * A conditional price: it applies when every condition it states matches the request. `utcStart`/`utcEnd` are HHMM
 * clock numbers (`1830` is 18:30 UTC), a half-open window [start, end) that wraps midnight when start is greater.
 */
export const AiPricingOverrideSchema = z
  .strictObject({
    minPromptTokens: z.number().int().min(0).optional(),
    utcStart: z.number().optional(),
    utcEnd: z.number().optional(),
    utcDays: z.array(z.enum(AI_WEEKDAYS)).min(1).readonly().optional(),
    ...OVERRIDE_PRICES,
  })
  .superRefine((value, ctx) => {
    if ((value.utcStart === undefined) !== (value.utcEnd === undefined)) {
      ctx.addIssue({ code: "custom", message: "utc_start and utc_end come together" });
      return;
    }
    if (value.utcStart !== undefined && value.utcEnd !== undefined) {
      if (!isClock(value.utcStart, false) || !isClock(value.utcEnd, true)) {
        ctx.addIssue({ code: "custom", message: "utc_start and utc_end are HHMM clock numbers (0000..2359; end may be 2400)" });
      } else if (value.utcStart === value.utcEnd) {
        ctx.addIssue({ code: "custom", message: "utc_start equals utc_end: an empty window" });
      }
    }
  })
  .readonly();
export type AiPricingOverride = z.infer<typeof AiPricingOverrideSchema>;

/**
 * A model's (or an offering's) price list, in USD. Per token, except `webSearch` (per search), `image` and
 * `imageOutput` (per image), `request` (per request). A key that is absent is not priced separately: see `priceUsage`
 * for what then bills at which price. `discount` is the fraction taken off the whole (0 none, 1 free).
 */
export const AiPricingSchema = z
  .strictObject({
    prompt: AiPriceSchema.optional(),
    completion: AiPriceSchema.optional(),
    request: AiPriceSchema.optional(),
    image: AiPriceSchema.optional(),
    imageToken: AiPriceSchema.optional(),
    imageOutput: AiPriceSchema.optional(),
    audio: AiPriceSchema.optional(),
    audioOutput: AiPriceSchema.optional(),
    inputAudioCache: AiPriceSchema.optional(),
    inputCacheRead: AiPriceSchema.optional(),
    inputCacheWrite: AiPriceSchema.optional(),
    inputCacheWrite1h: AiPriceSchema.optional(),
    internalReasoning: AiPriceSchema.optional(),
    webSearch: AiPriceSchema.optional(),
    overrides: z.array(AiPricingOverrideSchema).readonly().default(() => []),
    discount: z.number().min(0).max(1).optional(),
  })
  .readonly();
export type AiPricing = z.infer<typeof AiPricingSchema>;
export type AiPricingInput = z.input<typeof AiPricingSchema>;

type PriceName = Exclude<keyof AiPricing, "overrides" | "discount">;

const PRICE_NAMES: readonly (readonly [string, PriceName])[] = [
  ["prompt", "prompt"],
  ["completion", "completion"],
  ["request", "request"],
  ["image", "image"],
  ["image_token", "imageToken"],
  ["image_output", "imageOutput"],
  ["audio", "audio"],
  ["audio_output", "audioOutput"],
  ["input_audio_cache", "inputAudioCache"],
  ["input_cache_read", "inputCacheRead"],
  ["input_cache_write", "inputCacheWrite"],
  ["input_cache_write_1h", "inputCacheWrite1h"],
  ["internal_reasoning", "internalReasoning"],
  ["web_search", "webSearch"],
];

const OVERRIDE_PRICE_NAMES = new Map<string, keyof typeof OVERRIDE_PRICES>([
  ["prompt", "prompt"],
  ["completion", "completion"],
  ["audio", "audio"],
  ["input_audio_cache", "inputAudioCache"],
  ["input_cache_read", "inputCacheRead"],
  ["input_cache_write", "inputCacheWrite"],
  ["input_cache_write_1h", "inputCacheWrite1h"],
]);

const OVERRIDE_CONDITIONS = new Map<string, "minPromptTokens" | "utcStart" | "utcEnd" | "utcDays">([
  ["min_prompt_tokens", "minPromptTokens"],
  ["utc_start", "utcStart"],
  ["utc_end", "utcEnd"],
  ["utc_days", "utcDays"],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `parsePricing` returns: the typed list, and how many override entries the standard says to skip. */
export type ParsedPricing = {
  readonly pricing: AiPricing;
  /** Override entries with a condition field this module does not know. A catalogue loader should warn about them. */
  readonly skippedOverrides: number;
};

/**
 * The standard's snake_case pricing record (`prompt`, `input_cache_read`, `overrides`, `discount` ...) as an
 * `AiPricing`. Throws on a malformed record: a price that is not a plain decimal string, a negative, an exponent form,
 * an unknown top-level key, a malformed override. An override entry with an unknown condition field is skipped and
 * counted, never typed (the standard: skip what you do not recognise, do not apply its prices).
 */
export function parsePricing(raw: unknown): ParsedPricing {
  if (!isRecord(raw)) {
    throw new Error("pricing must be an object");
  }
  const camel: Record<string, unknown> = {};
  let skipped = 0;
  const known = new Map<string, PriceName>(PRICE_NAMES);
  for (const [key, value] of Object.entries(raw)) {
    const name = known.get(key);
    if (name !== undefined) {
      camel[name] = value;
    } else if (key === "discount") {
      camel["discount"] = value;
    } else if (key === "overrides") {
      if (!Array.isArray(value)) {
        throw new Error("pricing.overrides must be an array");
      }
      const kept: Record<string, unknown>[] = [];
      for (const entry of value as unknown[]) {
        if (!isRecord(entry)) {
          throw new Error("a pricing override must be an object");
        }
        const converted: Record<string, unknown> = {};
        let unknownCondition = false;
        for (const [field, fieldValue] of Object.entries(entry)) {
          const condition = OVERRIDE_CONDITIONS.get(field);
          const price = OVERRIDE_PRICE_NAMES.get(field);
          if (condition !== undefined) {
            converted[condition] = fieldValue;
          } else if (price !== undefined) {
            converted[price] = fieldValue;
          } else {
            unknownCondition = true;
          }
        }
        if (unknownCondition) {
          skipped += 1;
        } else {
          kept.push(converted);
        }
      }
      camel["overrides"] = kept;
    } else {
      throw new Error(`pricing has an unknown key: ${key}`);
    }
  }
  return { pricing: AiPricingSchema.parse(camel), skippedOverrides: skipped };
}

// ---------------------------------------------------------------------------------------------------------------
// Decimal arithmetic

function priceToScaled(price: string): bigint {
  const [whole = "0", fraction = ""] = price.split(".");
  return BigInt(whole) * PRICE_FACTOR + BigInt(fraction.padEnd(PRICE_SCALE, "0"));
}

/** `scaled` (at PRICE_SCALE) divided by `divisor`, rounded half up, as a decimal string at OUTPUT_SCALE, trimmed. */
function render(numerator: bigint, divisor: bigint): { text: string; raisedToSmallest: boolean } {
  const units = (numerator * 2n + divisor) / (divisor * 2n);
  if (units === 0n && numerator > 0n) {
    return { text: SMALLEST_UNIT, raisedToSmallest: true };
  }
  const digits = units.toString().padStart(OUTPUT_SCALE + 1, "0");
  const whole = digits.slice(0, digits.length - OUTPUT_SCALE);
  const fraction = digits.slice(digits.length - OUTPUT_SCALE).replace(/0+$/, "");
  return { text: fraction === "" ? whole : `${whole}.${fraction}`, raisedToSmallest: false };
}

/**
 * The exact sum of decimal strings of USD, rendered like a cost (at most 18 decimal places, half up, trailing zeros
 * trimmed). Addition is exact, so the order and the grouping never change the result. Throws on a value that is not a
 * plain non-negative decimal string. The sum of nothing is `"0"`.
 */
export function sumUsd(values: readonly string[]): string {
  let total = 0n;
  for (const value of values) {
    if (!isDecimalUsd(value)) {
      throw new RangeError(`not a decimal USD string: ${JSON.stringify(value)}`);
    }
    total += priceToScaled(value);
  }
  return render(total, ROUND_FACTOR).text;
}

/** -1, 0 or 1: how `a` compares with `b`, exactly. */
export function compareUsd(a: string, b: string): -1 | 0 | 1 {
  if (!isDecimalUsd(a) || !isDecimalUsd(b)) {
    throw new RangeError("compareUsd takes decimal USD strings");
  }
  const left = priceToScaled(a);
  const right = priceToScaled(b);
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * A discount as the exact ratio numerator / 10^places. A float is read as its shortest round-trip decimal text
 * (`String(0.05)` is "0.05", never 0.05000000000000000277...), which is the decimal the author wrote; that text is
 * then expanded exactly, exponent forms included (`1e-7`). No float arithmetic is done on it.
 */
function discountRatio(discount: number): { keep: bigint; denominator: bigint } {
  if (typeof discount !== "number" || !Number.isFinite(discount) || discount < 0 || discount > 1) {
    throw new RangeError(`discount must be a number from 0 to 1, got ${String(discount)}`);
  }
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(discount));
  if (match === null) {
    throw new RangeError(`discount is not a plain number: ${String(discount)}`);
  }
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? "0") - fraction.length;
  const digits = BigInt(`${match[1]}${fraction}`);
  const numerator = exponent >= 0 ? digits * 10n ** BigInt(exponent) : digits;
  const denominator = exponent >= 0 ? 1n : 10n ** BigInt(-exponent);
  return { keep: denominator - numerator, denominator };
}

// ---------------------------------------------------------------------------------------------------------------
// Pricing a usage

/**
 * What a call used. The first four are `AiUsage` (an `AiUsage` is assignable here as it is); the rest are optional
 * and zero when left out. The counts are disjoint, as `AiUsage` defines them (a turn's total tokens is their sum):
 * `inputTokens` are the prompt tokens that were neither cache reads nor cache writes.
 */
export type AiPricingUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  /** Of `cacheWriteTokens`, those written with the 1-hour TTL. */
  readonly cacheWrite1hTokens?: number;
  /**
   * Reasoning tokens a provider reports separately. A SUBSET of `outputTokens` (the reasoning guide: they are output
   * tokens), so they are never added to it: `outputTokens - reasoningTokens` bill at `completion`, the reasoning
   * tokens at `internalReasoning` (else `completion`, so the total is the same as not splitting them).
   */
  readonly reasoningTokens?: number;
  /** Audio input tokens (not in `inputTokens`), at `audio`. */
  readonly audioInputTokens?: number;
  /** Cached audio input tokens (not in `audioInputTokens`), at `inputAudioCache`, else `audio`. */
  readonly audioCacheTokens?: number;
  /** Audio output tokens (not in `outputTokens`), at `audioOutput`. */
  readonly audioOutputTokens?: number;
  /** Image tokens (not in `inputTokens`), at `imageToken`; unpriced when that price is absent. */
  readonly imageTokens?: number;
  /** Images sent, at `image`; unpriced when that price is absent. */
  readonly images?: number;
  /** Images generated, at `imageOutput`; unpriced when that price is absent. */
  readonly imagesOutput?: number;
  /** Web searches made, at `webSearch` each. */
  readonly webSearches?: number;
  /** Requests billed, at `request` each; 1 when left out. Costs nothing when the list has no `request`. */
  readonly requests?: number;
};

export type AiPricingOptions = {
  /** When the request was made: decides the UTC windows and days of the overrides. */
  readonly at: Date;
  /** Replaces `pricing.discount` when given (a fraction 0..1; an offering's discount supplied by the caller). */
  readonly discount?: number;
};

export type AiPricedUsage = {
  /**
   * The cost, a decimal string of USD at most 18 places (see `OUTPUT_SCALE`), or null when nothing could be priced.
   * When `unpriced` is true and this is not null it is the cost of the priced parts ONLY: a lower bound, not a cost.
   */
  readonly usd: string | null;
  /** Some part of the usage had no price (or there is no price list at all). Record the cost as null, never as `usd`. */
  readonly unpriced: boolean;
  /**
   * Each priced part, after the discount, keyed by the standard's price key (`prompt`, `completion`,
   * `input_cache_read`, `input_cache_write`, `input_cache_write_1h`, `internal_reasoning`, `web_search`, `request` ...).
   * Each is rounded on its own, so the parts may differ from `usd` in the last place: `usd` is rounded once from the
   * exact total.
   */
  readonly parts: Readonly<Record<string, string>>;
  /** How many override entries matched the request. */
  readonly appliedOverrides: number;
  /** Why something is unpriced, what fell back to what, and any rounding that changed a value. */
  readonly notes: readonly string[];
};

function count(name: string, value: number | undefined): bigint {
  const n = value ?? 0;
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${String(n)}`);
  }
  return BigInt(n);
}

function matches(override: AiPricingOverride, promptTokens: bigint, at: Date): boolean {
  if (override.minPromptTokens !== undefined && !(promptTokens > BigInt(override.minPromptTokens))) {
    return false;
  }
  if (override.utcStart !== undefined && override.utcEnd !== undefined) {
    const now = at.getUTCHours() * 100 + at.getUTCMinutes();
    const inside =
      override.utcStart < override.utcEnd
        ? now >= override.utcStart && now < override.utcEnd
        : now >= override.utcStart || now < override.utcEnd;
    if (!inside) {
      return false;
    }
  }
  if (override.utcDays !== undefined) {
    // `getUTCDay` is 0 for Sunday
    const day = AI_WEEKDAYS[(at.getUTCDay() + 6) % 7];
    if (day === undefined || !override.utcDays.includes(day)) {
      return false;
    }
  }
  return true;
}

type Line = { readonly key: string; readonly tokens: bigint; readonly price: string | undefined; readonly what: string };

/**
 * The cost of `usage` under `pricing`, exactly (decision 9 of the catalogue plan).
 *
 *   - Prompt tokens that are neither cache reads nor writes bill at `prompt`. Cache reads bill at `inputCacheRead`,
 *     else `prompt`. Cache writes at `inputCacheWrite`, else `prompt`; the 1-hour ones at `inputCacheWrite1h`, else
 *     the 5-minute price.
 *   - Completion tokens bill at `completion`; reasoning tokens (a subset of them) at `internalReasoning`, else
 *     `completion`.
 *   - Audio tokens at `audio` / `audioOutput` (cached audio at `inputAudioCache`, else `audio`): no further fallback.
 *   - Images only at an explicit `image` / `imageOutput` / `imageToken`. Web searches at `webSearch` each. A request
 *     at `request` each when that is set.
 *   - Overrides: every entry whose conditions all match the request applies, later entries winning per key; keys an
 *     entry leaves out keep the base price. `minPromptTokens` is strictly less than the request's TOTAL prompt tokens
 *     (input + cache reads + cache writes + audio + cached audio + image tokens). The window and days are those of
 *     `options.at` in UTC (a window that wraps midnight is judged by `at`'s own UTC day).
 *   - The discount (`options.discount`, else `pricing.discount`) multiplies the whole by (1 - discount), exactly.
 *
 * A usage that needs a price that is not there is `unpriced`; `usd` is then the priced part, or null when no part
 * could be priced. No `pricing` at all is `unpriced` with `usd` null, even for a usage of zero.
 * Throws RangeError on a count that is not a non-negative safe integer or a discount outside 0..1.
 */
export function priceUsage(pricing: AiPricing | undefined, usage: AiPricingUsage, options: AiPricingOptions): AiPricedUsage {
  const input = count("inputTokens", usage.inputTokens);
  const output = count("outputTokens", usage.outputTokens);
  const cacheRead = count("cacheReadTokens", usage.cacheReadTokens);
  const cacheWrite = count("cacheWriteTokens", usage.cacheWriteTokens);
  const cacheWrite1h = count("cacheWrite1hTokens", usage.cacheWrite1hTokens);
  const reasoning = count("reasoningTokens", usage.reasoningTokens);
  const audioIn = count("audioInputTokens", usage.audioInputTokens);
  const audioCache = count("audioCacheTokens", usage.audioCacheTokens);
  const audioOut = count("audioOutputTokens", usage.audioOutputTokens);
  const imageTokens = count("imageTokens", usage.imageTokens);
  const images = count("images", usage.images);
  const imagesOut = count("imagesOutput", usage.imagesOutput);
  const searches = count("webSearches", usage.webSearches);
  const requests = count("requests", usage.requests ?? 1);

  const notes: string[] = [];
  const discount = options.discount ?? pricing?.discount;
  const ratio = discountRatio(discount ?? 0);

  if (pricing === undefined) {
    notes.push("no pricing: the model is unpriced");
    return { usd: null, unpriced: true, parts: {}, appliedOverrides: 0, notes };
  }
  let reasoningInOutput = reasoning;
  if (reasoning > output) {
    notes.push(`reasoning tokens (${reasoning}) exceed output tokens (${output}): counted as ${output}`);
    reasoningInOutput = output;
  }
  let write1h = cacheWrite1h;
  if (cacheWrite1h > cacheWrite) {
    notes.push(`1-hour cache write tokens (${cacheWrite1h}) exceed cache write tokens (${cacheWrite}): counted as ${cacheWrite}`);
    write1h = cacheWrite;
  }

  const promptTokens = input + cacheRead + cacheWrite + audioIn + audioCache + imageTokens;
  const effective: Record<string, string | undefined> = {};
  for (const [, name] of PRICE_NAMES) {
    effective[name] = pricing[name];
  }
  let applied = 0;
  for (const override of pricing.overrides) {
    if (matches(override, promptTokens, options.at)) {
      applied += 1;
      for (const [key, value] of Object.entries(override)) {
        if (typeof value === "string") {
          effective[key] = value;
        }
      }
    }
  }
  const price = (...names: PriceName[]): { price: string | undefined; name: PriceName | undefined } => {
    for (const name of names) {
      const value = effective[name];
      if (value !== undefined) {
        return { price: value, name };
      }
    }
    return { price: undefined, name: undefined };
  };

  const lines: Line[] = [];
  const line = (key: string, tokens: bigint, chosen: PriceName[], what: string): void => {
    const found = price(...chosen);
    if (tokens > 0n && found.name !== undefined && found.name !== chosen[0]) {
      notes.push(`${what} billed at ${found.name}: no ${chosen[0]} price`);
    }
    lines.push({ key, tokens, price: found.price, what });
  };
  line("prompt", input, ["prompt"], "prompt tokens");
  line("input_cache_read", cacheRead, ["inputCacheRead", "prompt"], "cache read tokens");
  line("input_cache_write", cacheWrite - write1h, ["inputCacheWrite", "prompt"], "cache write tokens");
  line("input_cache_write_1h", write1h, ["inputCacheWrite1h", "inputCacheWrite", "prompt"], "1-hour cache write tokens");
  line("completion", output - reasoningInOutput, ["completion"], "completion tokens");
  line("internal_reasoning", reasoningInOutput, ["internalReasoning", "completion"], "reasoning tokens");
  line("audio", audioIn, ["audio"], "audio input tokens");
  line("input_audio_cache", audioCache, ["inputAudioCache", "audio"], "cached audio input tokens");
  line("audio_output", audioOut, ["audioOutput"], "audio output tokens");
  line("image_token", imageTokens, ["imageToken"], "image tokens");
  line("image", images, ["image"], "images");
  line("image_output", imagesOut, ["imageOutput"], "output images");
  line("web_search", searches, ["webSearch"], "web searches");
  if (effective["request"] !== undefined) {
    line("request", requests, ["request"], "requests");
  }

  // Lines that fell back to another key's price are merged into the part of the key they were billed at, so that
  // reasoning without `internalReasoning` is part of `completion`, not a part of its own.
  const parts: Record<string, bigint> = {};
  let unpriced = false;
  let total = 0n;
  for (const item of lines) {
    if (item.tokens === 0n) {
      continue;
    }
    if (item.price === undefined) {
      unpriced = true;
      notes.push(`${item.what} (${item.tokens}) have no price`);
      continue;
    }
    const cost = item.tokens * priceToScaled(item.price);
    total += cost;
    const key = partKey(item.key, effective);
    parts[key] = (parts[key] ?? 0n) + cost;
  }

  const anyPriced = Object.keys(parts).length > 0;
  const rendered: Record<string, string> = {};
  for (const [key, cost] of Object.entries(parts)) {
    rendered[key] = render(cost * ratio.keep, ROUND_FACTOR * ratio.denominator).text;
  }
  let usd: string | null = null;
  if (anyPriced || !unpriced) {
    const result = render(total * ratio.keep, ROUND_FACTOR * ratio.denominator);
    usd = result.text;
    if (result.raisedToSmallest) {
      notes.push(`the exact cost is below 10^-${OUTPUT_SCALE} USD: reported as the smallest unit, ${SMALLEST_UNIT}`);
    }
  }
  return { usd, unpriced, parts: rendered, appliedOverrides: applied, notes };
}

/** The part a line lands in: its own key, or the key whose price it fell back to when its own is absent. */
function partKey(key: string, effective: Record<string, string | undefined>): string {
  let result = key;
  if (key === "internal_reasoning" && effective["internalReasoning"] === undefined) {
    result = "completion";
  } else if (key === "input_cache_read" && effective["inputCacheRead"] === undefined) {
    result = "prompt";
  } else if (key === "input_cache_write" && effective["inputCacheWrite"] === undefined) {
    result = "prompt";
  } else if (key === "input_cache_write_1h" && effective["inputCacheWrite1h"] === undefined) {
    result = effective["inputCacheWrite"] === undefined ? "prompt" : "input_cache_write";
  } else if (key === "input_audio_cache" && effective["inputAudioCache"] === undefined) {
    result = "audio";
  }
  return result;
}
