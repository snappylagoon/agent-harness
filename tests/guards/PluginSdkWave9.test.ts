import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { wave9HostImports, verifyWave9ContractSyntax, WAVE9_HOST, WAVE9_PACKAGES } from "../../scripts/PluginSdkWave9Inventory";
import { resolveSdkRoot } from "../../scripts/PluginSdkPaths";

process.chdir(resolve(import.meta.dir, "../.."));
const SDK_ROOT = resolveSdkRoot("plugin");
const source = readFileSync(join(SDK_ROOT, "src", "Wave9.ts"), "utf8");
const hostSource = readFileSync(WAVE9_HOST, "utf8");

test("Wave 9 contracts erase and stay absent from SDK runtime exports", () => {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  expect(transpiler.transformSync(source).trim()).toBe("");
  const runtime = transpiler.transformSync(readFileSync(join(SDK_ROOT, "src", "index.ts"), "utf8"));
  for (const name of ["Wave9", ...Object.values(WAVE9_PACKAGES)]) expect(runtime).not.toContain(name);
  expect(() => verifyWave9ContractSyntax(source)).not.toThrow();
});

test.each([
  ["mutable", "readonly BuiltinTool:", "BuiltinTool:", "required readonly"],
  ["optional", "readonly BuiltinTool:", "readonly BuiltinTool?:", "required readonly"],
  ["missing", "interface UiHostBindings", "interface OtherBindings", "missing/empty"],
  ["runtime import", "", 'import { Context } from "@agent-harness/kernel";', "runtime import"],
  ["runtime export", "", 'export { Context } from "@agent-harness/kernel";', "runtime export"],
  ["runtime value", "", 'export const createHost = () => ({});', "runtime declaration"],
  ["sibling", "", 'import type { Private } from "@agent-harness/plugin-ui";', "sibling implementation"],
] as const)("rejects %s contract regression", (_name, from, to, error) => {
  expect(() => verifyWave9ContractSyntax(source.replace(from!, to!))).toThrow(error!);
});

test("host inventory visits four real nonempty objects and preserves original import identities", () => {
  const rows = wave9HostImports();
  for (const plugin of Object.keys(WAVE9_PACKAGES)) expect(rows.filter(row => row.plugin === plugin).length).toBeGreaterThan(0);
  expect(rows).toContainEqual({ plugin: "council", file: WAVE9_HOST, module: "@agent-harness/agent/tools/BuiltinNames", name: "BuiltinTool", typeOnly: false });
});

test.each([
  ["missing host", "export const uiBindings", "export const otherBindings", "missing explicit host"],
  ["empty host", /export const uiBindings = \{[\s\S]*?\} satisfies UiHostBindings;/, "export const uiBindings = {} satisfies UiHostBindings;", "empty host"],
  ["asserted host", "} satisfies UiHostBindings;", "} as UiHostBindings;", "missing explicit host"],
  ["wrapped identity", `export const uiBindings = {
  acceptsRisk,`, `export const uiBindings = {
  acceptsRisk: (...args) => acceptsRisk(...args),`, "original named values"],
  ["duplicate", `export const uiBindings = {
  acceptsRisk,`, `export const uiBindings = {
  acceptsRisk, acceptsRisk,`, "duplicate host binding"],
  ["unresolved original", `export const uiBindings = {
  acceptsRisk,`, `export const uiBindings = {
  invented,`, "missing original host import"],
] as const)("rejects %s inventory regression", (_name, from, to, error) => {
  expect(() => wave9HostImports(hostSource.replace(from!, to!))).toThrow(error!);
});

test("installed contracts and strict isolated consumers retain precise real host types", () => {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", resolve("scripts/PluginSdkWave9Check.ts")], {
    cwd: process.cwd(), timeout: 55000, stdout: "pipe", stderr: "pipe",
  });
  const output = result.stdout.toString() + result.stderr.toString();
  console.log(output);
  expect(result.exitCode, output).toBe(0);
  expect(output).toContain("original host values across four contracts");
  expect(output).toContain("strict standalone consumer with negative cases");
}, 60000);
