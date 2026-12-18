import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";

import { PluginCapability } from "@agent-harness/kernel";

import { scanText } from "./Imports";
import { ROOT } from "./SourceScan";

// The computer-tools plugin reaches the host only through `ctx.computerAutomation` (docs/PLUGIN_CAPABILITIES.md, "The never-list"):
// it imports no sessions, storage, event-bus or host code, no other plugin, and the capability string has one home.

const SOURCES = [...new Bun.Glob("packages/plugin-computer-tools/src/**/*.ts").scanSync({ cwd: ROOT })].map((path) => path.replaceAll("\\", "/")).sort();
const ALLOWED = new Set(["agent", "core", "kernel"]);
const NEVER = ["sessions", "storage", "event-bus", "host", "api", "supervisor", "plugin"];

test("the plugin has sources", () => {
  expect(SOURCES.length).toBeGreaterThan(0);
});

test("the plugin imports only agent, core and kernel of the repository, and no never-list package", () => {
  const offenders: string[] = [];
  for (const file of SOURCES) {
    for (const ref of scanText(file, readFileSync(`${ROOT}/${file}`, "utf8"))) {
      const pkg = ref.target.pkg;
      if (NEVER.some((name) => pkg === name || pkg.startsWith(`${name}-`)) || !ALLOWED.has(pkg)) offenders.push(`${file}: ${ref.specifier}`);
    }
  }
  expect(offenders).toEqual([]);
});

test("the capability string is spelled only in the kernel", () => {
  const literal = new RegExp(`["'\`]${PluginCapability.ComputerAutomation}["'\`]`);
  const found = SOURCES.filter((file) => literal.test(readFileSync(`${ROOT}/${file}`, "utf8")));
  expect(found).toEqual([]);
  expect(readFileSync(`${ROOT}/packages/kernel/src/Capabilities.ts`, "utf8")).toMatch(literal);
});
