
const DECIMAL = /^\d+(\.\d+)?$/;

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

export const perMillionToPerToken = (perMillion: string): string | null => shiftDecimal(perMillion, 6);

export const perTokenToPerMillion = (perToken: string): string | null => shiftDecimal(perToken, -6);
