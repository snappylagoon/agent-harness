import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { ROOT } from "./SourceScan";

// The golden runner and its tests stop only what they started, by pid (a tree kill of the own child). A kill by image or
// process name could end the person's own running app, so it is banned in the runner, its helpers and the golden tests.

const join2 = (...parts: readonly string[]): string => parts.join("");

// Built from parts so this file does not match its own rules (it is also excluded from the scan).
const RULES: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "taskkill by image name", pattern: new RegExp(String.raw`task` + String.raw`kill[\s\S]{0,80}?["'\s][/-]im\b`, "i") },
  { name: "pkill", pattern: new RegExp(String.raw`\bp` + String.raw`kill\b`) },
  { name: "killall", pattern: new RegExp(String.raw`\bkill` + String.raw`all\b`) },
  { name: "Stop-Process by name", pattern: new RegExp(String.raw`Stop-` + String.raw`Process[^\n]*-Name`, "i") },
  { name: "Get-Process by name piped to Stop", pattern: new RegExp(String.raw`Get-` + String.raw`Process[^\n]*-Name[^\n]*Stop`, "i") },
  { name: "wmic delete", pattern: new RegExp(String.raw`wm` + String.raw`ic[^\n]*delete`, "i") },
];

const stripComments = (source: string): string =>
  source.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (text) => text.replace(/[^\n]/g, " ")).replace(/^[ \t]*\/\/.*$/gm, "");

/** The names of the by-name kill rules the source breaks (whole-line comments are ignored); empty when clean. */
export function offendingKill(source: string): string[] {
  const code = stripComments(source);
  return RULES.filter((rule) => rule.pattern.test(code)).map((rule) => rule.name);
}

const tk = join2("task", "kill");
const offences: readonly [string, string, string][] = [
  ["taskkill /IM", `exec("${tk} /F /IM ${HARNESS_NAME}.exe")`, "taskkill by image name"],
  ["taskkill -im lower", `run(["${tk}", "-im", "app.exe"])`, "taskkill by image name"],
  ["pkill", `sh("${join2("p", "kill")} -f sidecar")`, "pkill"],
  ["killall", `sh("${join2("kill", "all")} node")`, "killall"],
  ["Stop-Process -Name", `ps("${join2("Stop-", "Process")} -Name app -Force")`, "Stop-Process by name"],
  ["Get-Process piped", `ps("${join2("Get-", "Process")} -Name app | Stop-Process")`, "Get-Process by name piped to Stop"],
  ["wmic delete", `ps("${join2("wm", "ic")} process where name='app.exe' delete")`, "wmic delete"],
];
const clean: readonly [string, string][] = [
  ["taskkill by pid tree", `exec("${tk} /PID " + pid + " /T /F")`],
  ["taskkill args by pid", `run(["${tk}", "/PID", String(pid), "/T", "/F"])`],
  ["process.kill", "process.kill(child.pid)"],
  ["path with /images", `const p = "${tk}-docs/images"`],
  ["whole-line comment", `// never ${tk} /IM by name\nconst a = 1;`],
];

describe("golden kill guard: offendingKill", () => {
  test.each(offences)("flags %s", (_label, source, rule) => {
    expect(offendingKill(source)).toContain(rule);
  });

  test.each(clean)("allows %s", (_label, source) => {
    expect(offendingKill(source)).toEqual([]);
  });
});

describe("golden kill guard: the real files", () => {
  test("no golden script or test kills a process by name", () => {
    const globs = ["scripts/golden/**/*.ts", "scripts/Golden.ts", "tests/golden/**/*.ts"];
    const files = globs
      .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: ROOT })])
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path !== "tests/guards/GoldenKill.test.ts");
    const found = files
      .map((path) => ({ path, rules: offendingKill(readFileSync(join(ROOT, path), "utf8")) }))
      .filter((entry) => entry.rules.length > 0);
    expect(found).toEqual([]);
  });
});
