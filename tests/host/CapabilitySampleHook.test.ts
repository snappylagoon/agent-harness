import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import { storageOf } from "@agent-harness/plugin-storage/Storage";
import { scrubHandler } from "../../packages/plugin-capability-sample/src/Sample";
import { SampleIds, SamplePlugin, SampleSecret } from "../../packages/plugin-capability-sample/src/Names";

import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { mountPluginHooks } from "../../packages/host/src/PluginHooks";

// Seam 1 of the capability sample: the plugin's `post_tool_use` gate scrubs the `acme_tok_` shape, next to the core scrub (docs/HOOKS.md).
// Secrets are built at run time: no secret-shaped literal is in this file.

const project = mkdtempSync(join(tmpdir(), "sample-hook-"));
afterAll(() => {
  try {
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a libSQL file the OS still holds
  }
});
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
const GATE_ALLOW = [PluginCapability.HooksGate, PluginCapability.TurnTools];
const DATA_ALLOW = `${PluginCapability.Data}:${SampleIds.Collection}`;
const SAMPLE_GRANT = { [SamplePlugin.Name]: [...GATE_ALLOW, DATA_ALLOW] };
const TENANT = "default";
const BREAKER = 5;
const BUILTIN_SCRUB = BUILTIN_HOOKS.find((hook) => hook.event === HookEvent.PostToolUse)?.id ?? "";

const callOf = (toolName: string, response: unknown, seq = 1) =>
  ({ session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq, event: HookEvent.PostToolUse, tool_name: toolName, tool_use_id: "u1", tool_input: {}, tool_response: response, step: 1, access: null }) as unknown as HookPayload;
const sampleCall = (response: unknown) => callOf(SampleIds.Tool, response);

let dbCount = 0;
const dbUrl = (name: string) => `libsql:${project.replaceAll("\\", "/")}/${name}.db`;
/** The sample's data needs the clock, the storage (a temp libSQL file) and the data service under it. */
const stack = (db: string) => [
  { id: "clock", module: "@agent-harness/plugin-clock/System" },
  { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: dbUrl(db) } },
  { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
];

async function world(rows: { id: string; module: string }[], allow: Record<string, string[]> = {}, db = `w${(dbCount += 1)}`) {
  const dispatcher = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) {
    dispatcher.register(hook);
  }
  const kernel = await bootHarness({ plugins: [...stack(db), ...rows] as never, baseUrl, reload: { cacheDir: project }, allow });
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

// Seam 4: the sample's collection and the scrub counter.
const SCOPE_USER = { kind: "user", id: "t1" }; // the counter scope id is the payload tenant
const handleOf = (kernel: { root: unknown }) => dataOf(kernel.root as Context).find(SamplePlugin.Name, SampleIds.Collection);
const ledgerState = async (kernel: { root: unknown }) => {
  const uow = await storageOf(kernel.root as Context).unitOfWork();
  try {
    return (await uow.pluginData.getCollection(TENANT, SamplePlugin.Name, SampleIds.Collection))?.state;
  } finally {
    await uow[Symbol.asyncDispose]();
  }
};
const hitsOf = async (kernel: { root: unknown }) => (await handleOf(kernel)?.get(SampleIds.Counter, [SCOPE_USER]))?.data["hits"];
/** The counter write is not awaited by the hook: wait, with a bound, until the record shows the count. */
async function untilHits(kernel: { root: unknown }, n: number): Promise<void> {
  for (let i = 0; i < 100 && (await hitsOf(kernel)) !== n; i += 1) {
    await Bun.sleep(50);
  }
}

describe("capability sample: the data state", () => {
  test("D1 mounted: the ledger says the collection is active", async () => {
    const { kernel, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    expect(await ledgerState(kernel)).toBe("active");
    await done();
  }, 60_000);

  test("D3 two tokens raise the counter by 2; no stored record holds the token", async () => {
    const { dispatcher, kernel, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    await out(dispatcher, `${TOKEN} ${TOKEN}`);
    await untilHits(kernel, 2);
    expect(await hitsOf(kernel)).toBe(2);
    const handle = handleOf(kernel)!;
    const page = await handle.list({ scopes: [SCOPE_USER, { kind: "session", id: "s1" }] });
    expect(JSON.stringify(page.rows)).not.toContain(SampleSecret.Prefix);
    await done();
  }, 60_000);

  test("D4 the data service itself does not check the grant: a path row with only hooks_gate still gets the collection (the foundation gap, see the report)", async () => {
    const { kernel, done } = await world([SAMPLE_ROW], { [SamplePlugin.Name]: GATE_ALLOW });
    expect(handleOf(kernel)).toBeDefined();
    await done();
  }, 60_000);

  test("D5 the counter is still there after a restart on the same file", async () => {
    const first = await world([SAMPLE_ROW], SAMPLE_GRANT, "restart");
    await out(first.dispatcher, TOKEN);
    await untilHits(first.kernel, 1);
    await first.done();
    const second = await world([SAMPLE_ROW], SAMPLE_GRANT, "restart");
    expect(await hitsOf(second.kernel)).toBe(1);
    await second.done();
  }, 60_000);

  test("D6 unmounted: the state is disabled, the data is kept, the token passes", async () => {
    const { dispatcher, kernel, done } = await world([SAMPLE_ROW], SAMPLE_GRANT);
    await out(dispatcher, TOKEN);
    await untilHits(kernel, 1);
    const handle = handleOf(kernel)!;
    await kernel.unmount(SamplePlugin.Name);
    for (let i = 0; i < 100 && (await ledgerState(kernel)) !== "disabled"; i += 1) {
      await Bun.sleep(50);
    }
    expect(await ledgerState(kernel)).toBe("disabled");
    expect((await handle.get(SampleIds.Counter, [SCOPE_USER]))?.data["hits"]).toBe(1);
    expect(await out(dispatcher, TOKEN)).toBeUndefined();
    await done();
  }, 60_000);

  test("a slow store does not change the verdict and is not a failure of the plugin", async () => {
    const slow: Parameters<typeof scrubHandler>[0] = {
      get: () => new Promise(() => undefined),
      upsert: () => new Promise(() => undefined),
    };
    const { handler } = scrubHandler(slow);
    const verdict = handler(callOf(SampleIds.Tool, TOKEN)) as { modified_output: string };
    expect(verdict.modified_output).toBe(SampleSecret.Replacement);
  });

  test("a failing store does not throw out of the handler", async () => {
    const broken: Parameters<typeof scrubHandler>[0] = {
      get: () => Promise.reject(new Error("store down")),
      upsert: () => Promise.reject(new Error("store down")),
    };
    const { handler, idle } = scrubHandler(broken);
    expect((handler(callOf(SampleIds.Tool, TOKEN)) as { modified_output: string }).modified_output).toBe(SampleSecret.Replacement);
    await idle();
  });
});
