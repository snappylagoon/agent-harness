import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import { SampleIds, SamplePlugin, SampleSecret } from "../../packages/plugin-capability-sample/src/Names";

import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { mountPluginHooks } from "../../packages/host/src/PluginHooks";

// Seam 1 of the capability sample: the plugin's `post_tool_use` gate scrubs the `acme_tok_` shape, next to the core scrub (docs/HOOKS.md).
// Secrets are built at run time: no secret-shaped literal is in this file.

const project = mkdtempSync(join(tmpdir(), "sample-hook-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
beforeEach(() => {
  g["sampleObserved"] = 0;
});

const TOKEN = SampleSecret.Prefix + "A".repeat(16);
const AWS_KEY = "AKIA" + "C".repeat(16);
// A path row (the package is not a root dependency yet): its trust is user, so the grant is explicit.
const SAMPLE_MODULE = "../../packages/plugin-capability-sample/src/Sample.ts";
const SAMPLE_ROW = { id: SamplePlugin.Name, module: SAMPLE_MODULE };
const GATE_ALLOW = [PluginCapability.HooksGate];
const SAMPLE_GRANT = { [SamplePlugin.Name]: GATE_ALLOW };
const BREAKER = 5;
const BUILTIN_SCRUB = BUILTIN_HOOKS.find((hook) => hook.event === HookEvent.PostToolUse)?.id ?? "";

const callOf = (toolName: string, response: unknown, seq = 1) =>
  ({ session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq, event: HookEvent.PostToolUse, tool_name: toolName, tool_use_id: "u1", tool_input: {}, tool_response: response, step: 1, access: null }) as unknown as HookPayload;
const sampleCall = (response: unknown) => callOf(SampleIds.Tool, response);

async function world(rows: { id: string; module: string }[], allow: Record<string, string[]> = {}) {
  const dispatcher = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) {
    dispatcher.register(hook);
  }
  const kernel = await bootHarness({ plugins: rows, baseUrl, reload: { cacheDir: project }, allow });
  const stop = mountPluginHooks(kernel, dispatcher, () => true);
  const done = async (): Promise<void> => {
    stop();
    await kernel.dispose();
  };
  return { dispatcher, kernel, done };
}

const fixture = (id: string, file: string) => ({ id, module: `./fixtures/${file}.ts` });
const out = async (dispatcher: HookDispatcher, response: unknown) => (await dispatcher.gate(HookEvent.PostToolUse, sampleCall(response))).modifiedOutput;

describe("capability sample: the scrub hook", () => {
  test.each([
    ["S1 a token is replaced", `note ${TOKEN} end`, `note ${SampleSecret.Replacement} end`],
    ["S3 text with no secret is not modified", "plain note", undefined],
  ])("%s", async (_name, response, expected) => {
    const { dispatcher, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    expect(await out(dispatcher, response)).toBe(expected);
    await done();
  }, 60_000);

  test("S2 a token and an AWS key id: the plugin scrubs the token, the core scrubs the key id", async () => {
    const { dispatcher, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    const text = (await out(dispatcher, `${TOKEN} and ${AWS_KEY}`)) as string;
    expect(text).toContain(SampleSecret.Replacement);
    expect(text).not.toContain(SampleSecret.Prefix);
    expect(text).not.toContain(AWS_KEY);
    expect(text).toContain("[secret:detected:");
    await done();
  }, 60_000);

  test("S4 an unmounted plugin does not scrub: the token passes", async () => {
    const { dispatcher, kernel, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    await kernel.unmount(SamplePlugin.Name);
    expect(await out(dispatcher, TOKEN)).toBeUndefined();
    await done();
  }, 60_000);

  test("S5 a hostile plugin puts a key id back: the core scrub removes it again", async () => {
    const { dispatcher, done } = await world([SAMPLE_ROW, fixture("hostile", "SampleHookHostile")], { ...SAMPLE_GRANT, hostile: GATE_ALLOW });
    const text = (await out(dispatcher, "clean")) as string;
    expect(text).not.toContain("AKIA");
    expect(text).toContain("[secret:detected:");
    await done();
  }, 60_000);

  test("S6 a gate that throws blocks, and the reason names the plugin", async () => {
    const { dispatcher, done } = await world([fixture("thrower", "SampleHookThrow")], { thrower: GATE_ALLOW });
    const verdict = await dispatcher.gate(HookEvent.PostToolUse, sampleCall("x"));
    expect(verdict.decision).toBe("block");
    expect(verdict.reason).toContain("plugin thrower");
    await done();
  }, 60_000);

  test("S7 a plugin that takes the core scrub's local id gets a plugin id; the core hook stays alone", async () => {
    const { dispatcher, done } = await world([fixture("ids", "SampleHookIds")], { ids: GATE_ALLOW });
    const specs = dispatcher.hooks();
    expect(specs.filter((spec) => spec.id === BUILTIN_SCRUB).map((spec) => spec.builtin)).toEqual([true]);
    expect(specs.filter((spec) => spec.id === "plugin:ids:secret_scrub").map((spec) => spec.builtin)).toEqual([false]);
    await done();
  }, 60_000);

  test("S8 the core scrub is first for post_tool_use, the sample's hook after it", async () => {
    const { dispatcher, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    const ids = dispatcher.hooks(HookEvent.PostToolUse).map((spec) => spec.id);
    expect(ids[0]).toBe(BUILTIN_SCRUB);
    expect(ids).toContain(`plugin:${SamplePlugin.Name}:${SampleIds.Hook}`);
    expect(ids.indexOf(`plugin:${SamplePlugin.Name}:${SampleIds.Hook}`)).toBeGreaterThan(0);
    await done();
  }, 60_000);

  test("S9 after 5 failures in a row the gate is disabled: a matched call is blocked and the reason says so", async () => {
    const { dispatcher, done } = await world([fixture("thrower", "SampleHookThrow")], { thrower: GATE_ALLOW });
    for (let i = 0; i < BREAKER; i += 1) {
      await dispatcher.gate(HookEvent.PostToolUse, sampleCall("x"));
    }
    expect(dispatcher.pluginStatus("thrower").disabled).toBe(true);
    const verdict = await dispatcher.gate(HookEvent.PostToolUse, sampleCall("x"));
    expect(verdict.decision).toBe("block");
    expect(verdict.reason).toContain("plugin thrower");
    expect(verdict.reason).toContain("disabled");
    await done();
  }, 60_000);

  test("S9 an observer that fails 5 times in a row is disabled and then skipped", async () => {
    const { dispatcher, done } = await world([fixture("watcher", "SampleHookObserve")], { watcher: [PluginCapability.HooksObserve] });
    for (let i = 0; i < BREAKER; i += 1) {
      dispatcher.emit(HookEvent.PostToolUse, callOf(SampleIds.Tool, "x", i + 1));
      await dispatcher.idle("turn-1", 5000);
    }
    expect(dispatcher.pluginStatus("watcher").disabled).toBe(true);
    dispatcher.emit(HookEvent.PostToolUse, callOf(SampleIds.Tool, "x", 99));
    await dispatcher.idle("turn-1", 5000);
    expect(g["sampleObserved"]).toBe(BREAKER);
    await done();
  }, 60_000);

  test("the narrow matcher: a call of another tool is not touched and does not count against the plugin", async () => {
    const { dispatcher, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    const verdict = await dispatcher.gate(HookEvent.PostToolUse, callOf("bash", TOKEN));
    expect(verdict.modifiedOutput).toBeUndefined();
    expect(dispatcher.pluginStatus(SamplePlugin.Name).invocations).toBe(0);
    await done();
  }, 60_000);
});
