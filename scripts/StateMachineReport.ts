// `bun scripts/StateMachineReport.ts`: how many hits each state machine rule has today, per package (optional, to measure the
// progress of the refactor waves). The guards in `tests/guards/StateMachineGuards.test.ts` are the gate; this only counts.
import { RULES, scanProduction } from "../tests/guards/StateMachine";

const counts = scanProduction();
const packageOf = (path: string): string => path.split("/").slice(0, 2).join("/");
const packages = [...new Set(RULES.flatMap((rule) => Object.keys(counts[rule]).map(packageOf)))].sort();

const pad = (text: string, width: number): string => text.padEnd(width);
console.log([pad("package", 36), ...RULES.map((rule) => pad(rule, 18))].join(""));
for (const name of packages) {
  const row = RULES.map((rule) => pad(String(Object.entries(counts[rule]).filter(([path]) => packageOf(path) === name).reduce((sum, [, n]) => sum + n, 0)), 18));
  console.log([pad(name, 36), ...row].join(""));
}
console.log([pad("total", 36), ...RULES.map((rule) => pad(String(Object.values(counts[rule]).reduce((sum, n) => sum + n, 0)), 18))].join(""));
