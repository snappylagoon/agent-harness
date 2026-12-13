// Prices of the model catalogue. A person types a price per million tokens (`3`, `0.25`); the files hold USD per token as a decimal string (`0.000003`).
// The conversion shifts the decimal point in the text, so no float arithmetic is involved and no artefact (`0.30000000000000004`) can appear.

const DECIMAL = /^\d+(\.\d+)?$/;

/** The digits of a non-negative decimal text moved `places` to the left (negative: to the right), without trailing zeros; null when it is not a decimal. */
export function shiftDecimal(text: string, places: number): string | null {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) {
    return null;
  }
  const [whole = "", fraction = ""] = trimmed.split(".");
  let digits = whole + fraction;
  let point = whole.length - places;
  if (point <= 0) {
    digits = "0".repeat(1 - point) + digits;
    point = 1;
  } else if (point > digits.length) {
    digits += "0".repeat(point - digits.length);
  }
  const integer = digits.slice(0, point).replace(/^0+(?=\d)/, "");
  const decimals = digits.slice(point).replace(/0+$/, "");
  return decimals === "" ? integer : `${integer}.${decimals}`;
}

/** What a person typed per million tokens, as the stored USD per token: `3` is `0.000003`. Null when it is not a non-negative decimal. */
export const perMillionToPerToken = (perMillion: string): string | null => shiftDecimal(perMillion, 6);

/** The stored USD per token, as the person reads it per million tokens: `0.000003` is `3`. Null when it is not a decimal. */
export const perTokenToPerMillion = (perToken: string): string | null => shiftDecimal(perToken, -6);
