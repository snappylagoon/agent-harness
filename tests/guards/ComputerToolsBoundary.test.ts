import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { join, relative } from "node:path";

import { PluginCapability } from "@agent-harness/kernel";

import { packageDir, scanText } from "./Imports";
import { ROOT } from "./SourceScan";


const PLUGIN_DIR = packageDir("plugin-computer-tools");
const SOURCES = [...new Bun.Glob("src/**/*.ts").scanSync({ cwd: PLUGIN_DIR })].map((path) => relative(ROOT, join(PLUGIN_DIR, path)).replaceAll("\\", "/")).sort();
/** The one harness contract a plugin may reach: the plugin SDK root, never an engine package or an SDK subpath. */
const SDK_ROOT = "@agent-harness/plugin-sdk";
const harnessOffenders = (file: string, text: string): string[] =>
  scanText(file, text).filter((ref) => ref.specifier !== SDK_ROOT).map((ref) => `${file}: ${ref.specifier}`);

test("the plugin has sources", () => {
  expect(SOURCES.length).toBeGreaterThan(0);
});

test("the plugin imports only the public plugin SDK root, never an engine package or an SDK subpath", () => {
  expect(SOURCES.flatMap((file) => harnessOffenders(file, readFileSync(`${ROOT}/${file}`, "utf8")))).toEqual([]);
});

test.each([
  ['import { x } from "@agent-harness/plugin-sdk";', 0],
  ['import { x } from "@agent-harness/plugin-sdk/Tools";', 1],
  ['import { x } from "@agent-harness/kernel";', 1],
  ['import { x } from "@agent-harness/plugin-tools";', 1],
  ['import "storage-mikro-libsql";', 1],
] as const)("harness import policy for %s", (text, offenders) => {
  expect(harnessOffenders("fixture.ts", text)).toHaveLength(offenders);
});

test("the capability string is spelled only in its protocol home", () => {
  const literal = new RegExp(`["'\`]${PluginCapability.ComputerAutomation}["'\`]`);
  const found = SOURCES.filter((file) => literal.test(readFileSync(`${ROOT}/${file}`, "utf8")));
  expect(found).toEqual([]);
  expect(readFileSync(`${ROOT}/packages/protocol/src/PluginCapabilities.ts`, "utf8")).toMatch(literal);
});
