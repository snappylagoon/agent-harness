import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import type { IDelegateOptions } from "@agent-harness/kernel";

import { hostDefaultOptions, pluginDelegateOptions } from "../../packages/host/src/PluginDelegates";

// Plugin delegate options in the host (docs/PLUGIN_CAPABILITIES.md, "Delegate options"): folded per delegate, default closed, fail closed.

const project = mkdtempSync(join(tmpdir(), "host-delegate-options-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
type Row = { options?: unknown; throws?: boolean; delayMs?: number; agents?: string[] };
const config = (value: Record<string, Row>): void => void (g["doConfig"] = value);
beforeEach(() => config({}));

const GRANT = [PluginCapability.DelegateOptions];
const IN_PROJECT = { sessionId: "s1", projectId: "p1", leadId: "lead" };
const NO_PROJECT = { ...IN_PROJECT, projectId: null };
const DEFAULT = { issue: "optional", taskFolder: "optional" } as const;

async function world(ids: string[], allow: Record<string, string[]> | undefined) {
  const plugins = ids.map((id) => ({ id, module: "./fixtures/DelegateOptionsRecorder.ts" }));
  return await bootHarness({ plugins, baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });
}
const grants = (...ids: string[]): Record<string, string[]> => Object.fromEntries(ids.map((id) => [id, GRANT]));

describe("the host default options", () => {
  test.each([
    ["a project chat", "p1", DEFAULT],
    ["no project", null, {}],
  ] as const)("%s", (_name, projectId, expected) => {
    expect(hostDefaultOptions({ projectId })).toEqual(expected);
  });
});

describe("plugin delegate options in the host", () => {
  test.each<[string, string[], Record<string, Row>, IDelegateOptions]>([
    ["required beats optional", ["p", "q"], { p: { options: { issue: "required" } }, q: { options: { issue: "optional" } } }, { issue: "required" }],
    ["required beats optional, other order", ["p", "q"], { p: { options: { issue: "optional" } }, q: { options: { issue: "required" } } }, { issue: "required" }],
    ["the fields of two plugins join", ["p", "q"], { p: { options: { issue: "optional" } }, q: { options: { taskFolder: "optional" } } }, DEFAULT],
    ["keys outside the patch are dropped", ["p"], { p: { options: { issue: "optional", maxRunning: 9, background: false, validateModel: true, instructions: "x" } } }, { issue: "optional" }],
    ["junk values add nothing: the default applies", ["p"], { p: { options: { issue: "always", taskFolder: 3 } } }, DEFAULT],
    ["a plugin that throws adds nothing: the default applies", ["p"], { p: { throws: true } }, DEFAULT],
    ["the entry of another delegate does not apply", ["p"], { p: { agents: ["other"], options: { issue: "required" } } }, DEFAULT],
    ["the entry of this delegate applies", ["p"], { p: { agents: ["reviewer"], options: { issue: "required" } } }, { issue: "required" }],
  ])("%s", async (_name, ids, rows, expected) => {
    config(rows);
    const kernel = await world(ids, grants(...ids));
    const told: string[] = [];
    const optionsOf = await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT, { log: (source) => told.push(source) });
    expect(optionsOf("reviewer")).toEqual(expected);
    expect(optionsOf("unknown")).toEqual({});
    expect(told).toEqual(rows["p"]?.throws === true ? ["plugin:p"] : []);
    await kernel.dispose();
  }, 60_000);

  test("a slow plugin is logged and the default applies", async () => {
    config({ p: { delayMs: 3000, options: { issue: "required" } } });
    const kernel = await world(["p"], grants("p"));
    const told: string[] = [];
    const optionsOf = await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT, { timeoutMs: 100, log: (source) => told.push(source) });
    expect(optionsOf("reviewer")).toEqual(DEFAULT);
    expect(told).toEqual(["plugin:p"]);
    await kernel.dispose();
  }, 60_000);

  test.each([
    ["a project chat", IN_PROJECT, DEFAULT],
    ["no project", NO_PROJECT, {}],
  ])("with no plugin the default is for %s", async (_name, scope, expected) => {
    const kernel = await world([], undefined);
    expect((await pluginDelegateOptions(kernel, ["reviewer"], scope))("reviewer")).toEqual(expected);
    await kernel.dispose();
  }, 60_000);

  test("no grant, the global kill, or an unmounted plugin: the plugin says nothing and the default applies", async () => {
    config({ p: { options: { issue: "required" } } });
    const closed = await world(["p"], undefined);
    expect((await pluginDelegateOptions(closed, ["reviewer"], IN_PROJECT))("reviewer")).toEqual(DEFAULT);
    await closed.dispose();
    const kernel = await world(["p"], grants("p"));
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({ issue: "required" });
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT, { enabled: () => false }))("reviewer")).toEqual(DEFAULT);
    await kernel.unmount("p");
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual(DEFAULT);
    await kernel.dispose();
  }, 60_000);
});
