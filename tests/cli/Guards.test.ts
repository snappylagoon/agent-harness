import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { ROOT } from "../guards/SourceScan";


const FOLDER = join(ROOT, "apps", `${HARNESS_NAME}-cli`, "src");
const sources = [...new Bun.Glob("**/*.ts").scanSync({ cwd: FOLDER })].map((file) => file.replaceAll("\\", "/")).sort();
const imports = (file: string): string[] =>
  [...readFileSync(join(FOLDER, file), "utf8").matchAll(/(?:\bimport|\bexport)\b[^;'"`]*?\bfrom\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]!);

const scoped = (names: string, tail = ""): RegExp => new RegExp(`^@${HARNESS_NAME}/(${names})${tail}`);
const SERVER_SIDE = scoped("api|host|core");
const PUBLIC = scoped("client-sdk|protocol", "$");
const ACP = scoped("acp|acp-agent", "$");
const UI_AUTHORING = scoped("plugin-ui", "(/Check|/Scaffold)?$");
const PLUGIN_AUTHORING = scoped("plugin-lint", "$");
const KERNEL = scoped("kernel", "$");

describe("what the CLI imports", () => {
  test("only the SDK, the protocol, node and its own files, apart from the server-side entry points", () => {
    const offenders = sources.flatMap((file) => imports(file).filter((s) => !/^(\.|node:)/.test(s) && !PUBLIC.test(s) && !SERVER_SIDE.test(s) && !ACP.test(s) && !UI_AUTHORING.test(s) && !PLUGIN_AUTHORING.test(s) && !KERNEL.test(s)).map((s) => `${file}: ${s}`));
    expect(offenders).toEqual([]);
  });

  test("the host and the API app are imported by `serve` and `--local` only", () => {
    const hostOrApi = scoped("api|host");
    expect(sources.filter((file) => imports(file).some((s) => hostOrApi.test(s)))).toEqual(["Connect.ts", "commands/Serve.ts"]);
  });

  test("the ACP packages are imported by `acp` only", () => {
    expect(sources.filter((file) => imports(file).some((s) => ACP.test(s)))).toEqual(["commands/Acp.ts"]);
  });

  test("the UI plugin authoring helpers are imported by `ui` only", () => {
    expect(sources.filter((file) => imports(file).some((s) => UI_AUTHORING.test(s)))).toEqual(["commands/Ui.ts"]);
  });

  test("the core root is imported by the `--local` caller only (the issue and project commands take their enums from the protocol)", () => {
    const core = scoped("core", "$");
    expect(sources.filter((file) => imports(file).some((s) => core.test(s)))).toEqual(["Connect.ts"]);
  });

  test("the core Async helper is imported by commands/Plugin.ts only, and no other core subpath is imported", () => {
    const coreAsync = scoped("core/Async", "$");
    expect(sources.filter((file) => imports(file).some((s) => coreAsync.test(s)))).toEqual(["commands/Plugin.ts"]);
    const core = scoped("core");
    const allowed = new RegExp(`^@${HARNESS_NAME}/core(?:/Async)?$`);
    expect(sources.flatMap((file) => imports(file).filter((s) => core.test(s) && !allowed.test(s)).map((s) => `${file}: ${s}`))).toEqual([]);
  });

  test("the SDK's testing entry is for tests: no production file imports it", () => {
    expect(sources.filter((file) => imports(file).some((s) => s.endsWith("/testing")))).toEqual([]);
  });

  test("the plugin lint root is imported by commands/Plugin.ts only, not its subpaths", () => {
    expect(sources.filter((file) => imports(file).some((s) => PLUGIN_AUTHORING.test(s)))).toEqual(["commands/Plugin.ts"]);
  });

  test("the kernel root is imported by the disposable plugin runtime helper only, not its subpaths", () => {
    expect(sources.filter((file) => imports(file).some((s) => KERNEL.test(s)))).toEqual(["commands/PluginRuntime.ts"]);
  });
});
