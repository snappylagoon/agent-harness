export type FilePosition = { readonly line: number; readonly column?: number };

export function isFilePosition(value: unknown): value is FilePosition {
  if (value === null || typeof value !== "object" || !("line" in value)) return false;
  const positive = (number: unknown): boolean => typeof number === "number" && Number.isSafeInteger(number) && number > 0;
  return positive(value.line) && (!("column" in value) || positive(value.column));
}
