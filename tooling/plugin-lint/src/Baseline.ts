import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Diagnostic } from "./Types";

// Repeated keys retain their multiplicity. Moving a line alone is harmless.
export function keyOf(d: Diagnostic): string {
  return JSON.stringify([d.file, d.owner, d.rule, d.specifier, d.form ?? ""]);
}

export function changes(current: readonly Diagnostic[], recorded: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const key of recorded) counts.set(key, (counts.get(key) ?? 0) + 1);
  const errors: string[] = [];
  for (const d of current) {
    const key = keyOf(d);
    const count = counts.get(key) ?? 0;
    if (count) counts.set(key, count - 1);
    else errors.push(format(d));
  }
  for (const [key, count] of counts) {
    if (count) errors.push("Remove " + count + " stale allowance(s) for " + key);
  }
  return errors;
}

export function format(d: Diagnostic): string {
  return d.file + ":" + d.line + " " + d.rule + " " + d.specifier + " [" + d.owner + "] " + d.fix;
}

export function baseline(root: string): string[] {
  const path = join(root, "tests/guards/plugin-lint-baseline.json");
  const rows = JSON.parse(readFileSync(path, "utf8")) as string[][];
  return rows.map(row => JSON.stringify(row));
}
