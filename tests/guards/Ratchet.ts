import { readFileSync } from "node:fs";
import { join } from "node:path";


type Exceptions = Readonly<Record<string, Readonly<Record<string, number>>>>;

const exceptions: Exceptions = JSON.parse(readFileSync(join(import.meta.dir, "ratchet-exceptions.json"), "utf8"));

export function ratchetProblems(rule: string, found: Readonly<Record<string, number>>): string[] {
  const allowed = exceptions[rule] ?? {};
  const problems: string[] = [];
  for (const path of new Set([...Object.keys(found), ...Object.keys(allowed)])) {
    const now = found[path] ?? 0;
    const was = allowed[path] ?? 0;
    if (now > was) {
      problems.push(`${path}: ${now} (recorded ${was}): use the shared constant or helper, do not add an exception`);
    } else if (now < was) {
      problems.push(`${path}: ${now} (recorded ${was}): lower the recorded count in ratchet-exceptions.json`);
    }
  }
  return problems;
}

export function recordedCount(rule: string): number {
  return Object.values(exceptions[rule] ?? {}).reduce((sum, count) => sum + count, 0);
}
