import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";

import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { mountPluginHooks } from "../../packages/host/src/PluginHooks";

// Plugin hooks in the host (docs/HOOKS.md): the `hooks` registry feeds the host's dispatcher, after the built-ins, and follows the plugin's life.

const project = mkdtempSync(join(tmpdir(), "host-hooks-"));
afterAll(() => rmSync(project, { recursive: true, force: true }));
const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
const g = globalThis as Record<string, unknown>;
const ran = (): string[] => (g["hookRan"] ??= []) as string[];
const refused = (): string[] => (g["hookRefused"] ??= []) as string[];
beforeEach(() => {
  ran().length = 0;
  refused().length = 0;
});

const BUILTIN_IDS = BUILTIN_HOOKS.map((hook) => hook.id);
const call = { session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq: 1, event: HookEvent.PreToolUse, tool_name: "bash", tool_use_id: "u1", tool_input: { command: "ls" }, step: 1, access: null } as unknown as HookPayload;

async function world(allow: Record<string, string[]> | undefined, enabled = true) {
  const dispatcher = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) {
    dispatcher.register(hook);
  }
  const kernel = await bootHarness({ plugins: [{ id: "p", module: "./fixtures/HookRecorder.ts" }], baseUrl, reload: { cacheDir: project }, ...(allow === undefined ? {} : { allow }) });
  const stop = mountPluginHooks(kernel, dispatcher, () => enabled);
  return { dispatcher, kernel, stop };
}

describe("plugin hooks in the host dispatcher", () => {
  test("with a grant: the hook runs after the built-ins and asks", async () => {
    const { dispatcher, kernel, stop } = await world({ p: [PluginCapability.HooksGate] });
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual([...BUILTIN_IDS, "plugin:p:g", "plugin:p:secret_scrub"]);
    expect((await dispatcher.gate(HookEvent.PreToolUse, call)).decision).toBe("ask");
    expect(ran()).toEqual(["g", "builtin:secret_scrub"]);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("a plugin cannot take a builtin id: its hook is a plugin hook and the builtin stays alone", async () => {
    const { dispatcher, kernel, stop } = await world({ p: [PluginCapability.HooksGate] });
    const specs = dispatcher.hooks();
    expect(specs.filter((spec) => spec.id === "builtin:secret_scrub").map((spec) => spec.builtin)).toEqual([true]);
    expect(specs.filter((spec) => spec.id.startsWith("plugin:p:")).map((spec) => spec.builtin)).toEqual([false, false]);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("with no grant: capability_denied and nothing registered", async () => {
    const { dispatcher, kernel, stop } = await world(undefined);
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
    expect(refused()).toEqual([AiErrorCode.CapabilityDenied, AiErrorCode.CapabilityDenied]);
    expect((await dispatcher.gate(HookEvent.PreToolUse, call)).decision).not.toBe("ask");
    expect(ran()).toEqual([]);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("an unmount removes the hooks: a later call does not run them", async () => {
    const { dispatcher, kernel, stop } = await world({ p: [PluginCapability.HooksGate] });
    await kernel.unmount("p");
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
    await dispatcher.gate(HookEvent.PreToolUse, call);
    expect(ran()).toEqual([]);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("the global kill: no plugin hook is registered, and the built-ins stay", async () => {
    const { dispatcher, kernel, stop } = await world({ p: [PluginCapability.HooksGate] }, false);
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
    await dispatcher.gate(HookEvent.PreToolUse, call);
    expect(ran()).toEqual([]);
    stop();
    await kernel.dispose();
  }, 60_000);
});
