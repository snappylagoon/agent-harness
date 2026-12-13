import { z } from "zod";

/**
 * Money in the records is a decimal string, the TS form of Python's `Decimal`: exact, never a float. Arithmetic (a turn
 * adds the cost of each call to its spend) is done here on integers scaled by 10^SCALE, so `0.1 + 0.2` is `0.3`.
 */
const SCALE = 18;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** A decimal string such as `"0.0001234"`. */
export const AiDecimalSchema = z.string().regex(DECIMAL, "a decimal number, such as 0.0125");
export type AiDecimal = z.infer<typeof AiDecimalSchema>;

function scaled(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (match === null) {
    throw new Error(`${value} is not a decimal number`);
  }
  const fraction = (match[3] ?? "").padEnd(SCALE, "0").slice(0, SCALE);
  const whole = BigInt(`${match[2]}${fraction}`);
  return match[1] === "-" ? -whole : whole;
}

function unscaled(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(SCALE + 1, "0");
  const whole = digits.slice(0, digits.length - SCALE);
  const fraction = digits.slice(digits.length - SCALE).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** `a + b`, exactly. */
export function decimalAdd(a: string, b: string): string {
  return unscaled(scaled(a) + scaled(b));
}

/**
 * `total` split by `weights` (token counts): decimal strings that add up to exactly `total`. Each part is the floor of its exact
 * share at the 18th place; the few units left over go to the largest weight, so no digit is lost or invented. All weights zero: none.
 */
export function decimalShares(total: string, weights: readonly number[]): string[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0) {
    return weights.map(() => "0");
  }
  const whole = scaled(total);
  const parts = weights.map((weight) => (whole * BigInt(weight)) / BigInt(sum));
  const rest = whole - parts.reduce((acc, part) => acc + part, 0n);
  let largest = 0;
  weights.forEach((weight, index) => {
    if (weight > (weights[largest] ?? 0)) {
      largest = index;
    }
  });
  parts[largest] = (parts[largest] ?? 0n) + rest;
  return parts.map(unscaled);
}
