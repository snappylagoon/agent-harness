import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import type { IDelegateOptions } from "@agent-harness/kernel";

import { pluginDelegateOptions } from "../../packages/host/src/PluginDelegates";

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

describe("plugin delegate options in the host", () => {
  test.each<[string, string[], Record<string, Row>, IDelegateOptions]>([
    ["required beats optional", ["p", "q"], { p: { options: { issue: "required" } }, q: { options: { issue: "optional" } } }, { issue: "required" }],
    ["required beats optional, other order", ["p", "q"], { p: { options: { issue: "optional" } }, q: { options: { issue: "required" } } }, { issue: "required" }],
    ["the fields of two plugins join", ["p", "q"], { p: { options: { issue: "optional" } }, q: { options: { taskFolder: "optional" } } }, DEFAULT],
    ["keys outside the patch are dropped", ["p"], { p: { options: { issue: "optional", maxRunning: 9, background: false, validateModel: true, instructions: "x" } } }, { issue: "optional" }],
    ["junk values add nothing", ["p"], { p: { options: { issue: "always", taskFolder: 3 } } }, {}],
    ["a plugin that throws adds nothing", ["p"], { p: { throws: true } }, {}],
    ["the entry of another delegate does not apply", ["p"], { p: { agents: ["other"], options: { issue: "required" } } }, {}],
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

  test("a slow plugin is logged and adds nothing", async () => {
    config({ p: { delayMs: 3000, options: { issue: "required" } } });
    const kernel = await world(["p"], grants("p"));
    const told: string[] = [];
    const optionsOf = await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT, { timeoutMs: 100, log: (source) => told.push(source) });
    expect(optionsOf("reviewer")).toEqual({});
    expect(told).toEqual(["plugin:p"]);
    await kernel.dispose();
  }, 60_000);

  test("with no plugin a delegate takes nothing", async () => {
    const kernel = await world([], undefined);
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({});
    await kernel.dispose();
  }, 60_000);

  test("no grant, the global kill, or an unmounted plugin: the plugin says nothing", async () => {
    config({ p: { options: { issue: "required" } } });
    const closed = await world(["p"], undefined);
    expect((await pluginDelegateOptions(closed, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({});
    await closed.dispose();
    const kernel = await world(["p"], grants("p"));
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({ issue: "required" });
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT, { enabled: () => false }))("reviewer")).toEqual({});
    await kernel.unmount("p");
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({});
    await kernel.dispose();
  }, 60_000);
});

describe("the bundled issue-gate plugin owns the issue and task_folder arguments", () => {
  const GATE = "@agent-harness/plugin-issue-gate/IssueGate";
  const FILE = pathToFileURL(`${import.meta.dir}/../../packages/plugin-issue-gate/src/IssueGate.ts`).href;
  const boot = async (allow: Record<string, string[]> | undefined, module = GATE) =>
    await bootHarness({ plugins: [{ id: "gate", module }], baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });
  const BOTH = [PluginCapability.HooksGate, PluginCapability.DelegateOptions];

  test.each([
    ["a project chat", IN_PROJECT, DEFAULT],
    ["no project", NO_PROJECT, {}],
  ])("granted: %s", async (_name, scope, expected) => {
    const kernel = await boot({ gate: BOTH });
    expect((await pluginDelegateOptions(kernel, ["reviewer"], scope))("reviewer")).toEqual(expected);
    await kernel.dispose();
  }, 60_000);

  test.each<[string, Record<string, string[]> | undefined, string]>([
    ["no grant (not bundled)", undefined, FILE],
    ["only hooks_gate", { gate: [PluginCapability.HooksGate] }, GATE],
  ])("default closed with %s: a project chat takes nothing", async (_name, allow, module) => {
    const kernel = await boot(allow, module);
    expect((await pluginDelegateOptions(kernel, ["reviewer"], IN_PROJECT))("reviewer")).toEqual({});
    await kernel.dispose();
  }, 60_000);
});
