// Human output: plain text, aligned columns, no colour (a pipe and a terminal read the same).

type Cell = string | number | boolean | null | undefined;

const text = (value: Cell): string => (value === null || value === undefined ? "-" : String(value));

/** Columns padded to the widest cell; a trailing column is not padded. */
export function renderTable(headers: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const cells = [headers.map((h) => h.toUpperCase()), ...rows.map((row) => row.map(text))];
  const widths = headers.map((_, column) => Math.max(...cells.map((row) => (row[column] ?? "").length)));
  return cells.map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]!))).join("  ")).join("\n");
}

/** `key: value` lines, keys aligned. */
export function renderPairs(pairs: readonly (readonly [string, Cell])[]): string {
  const width = Math.max(0, ...pairs.map(([key]) => key.length));
  return pairs.map(([key, value]) => `${`${key}:`.padEnd(width + 1)} ${text(value)}`).join("\n");
}

/** A value for one line: strings as they are, anything else as compact JSON, cut at `max`. */
export function inline(value: unknown, max = 100): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  const flat = raw.replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

export const shorten = (value: string | null | undefined, max: number): string => inline(value ?? "", max);

export const bytesLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

/** "none" for an empty list, so a person sees the command worked. */
export const orNone = (body: string, count: number, what: string): string => (count === 0 ? `no ${what}` : body);
