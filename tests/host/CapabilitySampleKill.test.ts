import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType, PluginAuditKind } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { KillStage, PluginCapability, PluginTrust, SAFE_MODE_ENV, SAFE_MODE_REASON, bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";

import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { SampleIds, SamplePlugin, SampleSecret } from "../../packages/plugin-capability-sample/src/Names";
import { PROBE_RESULT_KEY } from "../../packages/plugin-capability-sample/src/Probe";
import { PATH_CAPABILITIES, PATH_LATCH_KEY, PATH_LATE_OUTPUT, PATH_PLUGIN } from "./fixtures/CapabilitySamplePath";

// Kill and safe mode of the capability sample (K1 to K8 of docs/specs/2026-12-18-plugin-sample-proof-plan.md, "Safe mode and kill").
// The bundled sample and probe are held modules (a program module is bundled); the path-row fixture is the user-tier copy of the sample.
// Secrets are built at run time: no secret-shaped literal is in this file.

const ann = AiCallerSchema.parse({ id: "ann" });
const g = globalThis as Record<string, unknown>;
const HELD_SAMPLE = "held:capability-sample";
const HELD_PROBE = "held:capability-sample-probe";
const PATH_MODULE = join(import.meta.dir, "fixtures/CapabilitySamplePath.ts").replaceAll("\\", "/");
const TOKEN = SampleSecret.Prefix + "A".repeat(16);
const AWS_KEY = "AKIA" + "C".repeat(16);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0).reverse()) {
    try {
      await undo();
    } catch {
      // a libSQL file the OS still holds
    }
  }
  delete g[PATH_LATCH_KEY];
  delete g[PROBE_RESULT_KEY];
});

type WorldOptions = { sample?: boolean; probe?: boolean; path?: boolean; safeMode?: boolean };

async function world(options: WorldOptions) {
  const dir = mkdtempSync(join(tmpdir(), "sample-kill-"));
  const overrides = join(dir, "plugin-overrides.json");
  const slash = dir.replaceAll("\\", "/");
  const modules: Record<string, object> = {};
  const rows: Record<string, unknown>[] = [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
    { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
  ];
  if (options.sample === true) {
    modules[HELD_SAMPLE] = (await import("../../packages/plugin-capability-sample/src/Sample")) as object;
    rows.push({ id: SamplePlugin.Name, module: HELD_SAMPLE });
  }
  if (options.probe === true) {
    modules[HELD_PROBE] = (await import("../../packages/plugin-capability-sample/src/Probe")) as object;
    rows.push({ id: SamplePlugin.ProbeName, module: HELD_PROBE });
  }
  if (options.path === true) {
    rows.push({ id: PATH_PLUGIN, module: PATH_MODULE });
  }
  const dispatcher = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) {
    dispatcher.register(hook);
  }
  const host: IHost = await createHost({
    plugins: rows as never,
    modules,
    allow: { [PATH_PLUGIN]: [...PATH_CAPABILITIES] },
    pluginOverrides: overrides,
    safeMode: options.safeMode ?? false,
    hooks: dispatcher,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false },
  } as never);
  cleanups.push(async () => {
    await host.dispose();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return { host, dispatcher, overrides };
}

const statusOf = (kernel: IKernel, id: string) => kernel.snapshot().plugins.find((row) => row.id === id);
const audits = async (host: IHost) => {
  await host.pluginAudit.flush();
  return (await (await host.bus()).read(["**"], 0, 500)).events.filter((event) => event.type === EventType.PluginAudit).map((event) => event.data as Record<string, unknown>);
};
const auditsOf = async (host: IHost, kind: string) => (await audits(host)).filter((fact) => fact.kind === kind);
const callOf = (response: unknown) =>
  ({ session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq: 1, event: HookEvent.PostToolUse, tool_name: SampleIds.Tool, tool_use_id: "u1", tool_input: {}, tool_response: response, step: 1, access: null }) as unknown as HookPayload;
const gateOut = async (dispatcher: HookDispatcher, response: unknown) => (await dispatcher.gate(HookEvent.PostToolUse, callOf(response))).modifiedOutput;
const toolNames = async (host: IHost) => (await host.listTools({ caller: ann })).items.map((item) => item.name);
const recordStages = (kernel: IKernel, seen: string[]) => {
  for (const stage of [KillStage.Services, KillStage.TurnTools, KillStage.Hooks]) {
    kernel.registerKillStage(stage, (id) => void seen.push(`${stage}:${id}`));
  }
};

describe("K1 safe mode at boot", () => {
  test("bundled plugins mount, the path-row copy fails at start with the safe mode reason", async () => {
    const { host } = await world({ sample: true, probe: true, path: true, safeMode: true });
    expect(host.kernel.safeMode()).toBe(true);
    expect([SamplePlugin.Name, SamplePlugin.ProbeName].map((id) => statusOf(host.kernel, id)?.status)).toEqual(["active", "active"]);
    expect(statusOf(host.kernel, PATH_PLUGIN)).toMatchObject({ status: "failed", trust: PluginTrust.User, error: SAFE_MODE_REASON });
  }, 60_000);

  test("the environment variable asks for it the same way", async () => {
    const before = process.env[SAFE_MODE_ENV];
    process.env[SAFE_MODE_ENV] = "1";
    cleanups.push(() => {
      if (before === undefined) {
        delete process.env[SAFE_MODE_ENV];
      } else {
        process.env[SAFE_MODE_ENV] = before;
      }
    });
    const dir = mkdtempSync(join(tmpdir(), "sample-kill-env-"));
    const kernel = await bootHarness({
      plugins: [{ id: PATH_PLUGIN, module: PATH_MODULE }] as never,
      safeMode: process.env[SAFE_MODE_ENV] === "1",
      allow: { [PATH_PLUGIN]: [...PATH_CAPABILITIES] },
      reload: { cacheDir: dir },
    });
    cleanups.push(async () => {
      await kernel.dispose();
      rmSync(dir, { recursive: true, force: true });
    });
    expect(statusOf(kernel, PATH_PLUGIN)).toMatchObject({ status: "failed", error: SAFE_MODE_REASON });
  }, 60_000);
});

describe("K2 setSafeMode", () => {
  test("it takes effect on restart, leaves one safe mode fact, and the running kernel is unchanged", async () => {
    const { host } = await world({ sample: true });
    expect(host.setSafeMode(true, "ann")).toEqual({ enabled: true, takesEffect: "restart", persisted: true });
    expect(host.kernel.safeMode()).toBe(false);
    expect(statusOf(host.kernel, SamplePlugin.Name)?.status).toBe("active");
    expect(await auditsOf(host, PluginAuditKind.SafeMode)).toEqual([expect.objectContaining({ plugin: "", actor: "ann" })]);
  }, 60_000);
});

describe("K3 killPlugin", () => {
  test("the stages run in kill order, the tool is gone, one kill fact, the override says enabled false", async () => {
    const { host, dispatcher, overrides } = await world({ sample: true });
    const seen: string[] = [];
    recordStages(host.kernel, seen);
    expect(await toolNames(host)).toContain(SampleIds.Tool);
    const result = await host.killPlugin(SamplePlugin.Name, "ann");
    expect(seen).toEqual([`${KillStage.Hooks}:${SamplePlugin.Name}`, `${KillStage.TurnTools}:${SamplePlugin.Name}`, `${KillStage.Services}:${SamplePlugin.Name}`]);
    expect(result).toMatchObject({ id: SamplePlugin.Name, persisted: true });
    expect(result.stages.map((one) => one.stage)).toEqual([KillStage.Hooks, KillStage.TurnTools, KillStage.Services]);
    expect(statusOf(host.kernel, SamplePlugin.Name)?.enabled).toBe(false);
    expect(await toolNames(host)).not.toContain(SampleIds.Tool);
    expect(dispatcher.hooks(HookEvent.PostToolUse).map((spec) => spec.id)).not.toContain(`plugin:${SamplePlugin.Name}:${SampleIds.Hook}`);
    expect(JSON.parse(readFileSync(overrides, "utf8")).plugins[SamplePlugin.Name]).toEqual({ enabled: false });
    expect(await auditsOf(host, PluginAuditKind.Kill)).toEqual([expect.objectContaining({ plugin: SamplePlugin.Name, actor: "ann" })]);
  }, 60_000);
});

describe("K4 and K5 after the kill the core scrub still stands alone", () => {
  test.each([
    ["K4 an acme token passes unchanged", TOKEN, (text: string) => expect(text).toBe(TOKEN)],
    ["K5 an AWS key id is still scrubbed by core", AWS_KEY, (text: string) => (expect(text).not.toContain(AWS_KEY), expect(text).toContain("[secret:detected:"))],
  ] as const)("%s", async (_name, response, check) => {
    const { host, dispatcher } = await world({ sample: true });
    expect(await gateOut(dispatcher, TOKEN)).toBe(SampleSecret.Replacement);
    await host.killPlugin(SamplePlugin.Name, "ann");
    const verdict = await dispatcher.gate(HookEvent.PostToolUse, callOf(response));
    check((verdict.modifiedOutput as string | undefined) ?? response);
  }, 60_000);
});

describe("K6 global kill", () => {
  test("the bundled sample keeps running; a path-row start is refused with capability_denied and one fact", async () => {
    const { host, dispatcher } = await world({ sample: true });
    await host.setGlobalKill(true, "ann");
    expect(host.kernel.globalKill()).toBe(true);
    expect(statusOf(host.kernel, SamplePlugin.Name)?.status).toBe("active");
    expect(await gateOut(dispatcher, TOKEN)).toBe(SampleSecret.Replacement);
    await expect(host.kernel.mount({ id: PATH_PLUGIN, module: PATH_MODULE } as never)).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
    expect(await auditsOf(host, PluginAuditKind.CapabilityDenied)).toEqual([expect.objectContaining({ plugin: PATH_PLUGIN, capability: PluginCapability.ContributeTools })]);
  }, 60_000);
});

describe("K7 a kill stage that throws", () => {
  test("the report lists its error and the later stages still run", async () => {
    const { host } = await world({ path: true });
    const seen: string[] = [];
    host.kernel.registerKillStage(KillStage.Hooks, () => {
      throw new Error("hooks stage failed");
    });
    host.kernel.registerKillStage(KillStage.TurnTools, (id) => void seen.push(`${KillStage.TurnTools}:${id}`));
    host.kernel.registerKillStage(KillStage.Services, (id) => void seen.push(`${KillStage.Services}:${id}`));
    const report = await host.kernel.kill(PATH_PLUGIN);
    expect(report.stages).toEqual([{ stage: KillStage.Hooks, error: "hooks stage failed" }, { stage: KillStage.TurnTools }, { stage: KillStage.Services }]);
    expect(seen).toEqual([`${KillStage.TurnTools}:${PATH_PLUGIN}`, `${KillStage.Services}:${PATH_PLUGIN}`]);
    expect(statusOf(host.kernel, PATH_PLUGIN)?.enabled).toBe(false);
  }, 60_000);
});

describe("K8 a hook in flight when the plugin goes away", () => {
  test("its late answer is dropped", async () => {
    const { host, dispatcher } = await world({ path: true });
    let release: () => void = () => undefined;
    g[PATH_LATCH_KEY] = new Promise<void>((resolve) => (release = resolve));
    const pending = dispatcher.gate(HookEvent.PostToolUse, callOf("clean"));
    await Bun.sleep(50);
    await host.killPlugin(PATH_PLUGIN, "ann");
    release();
    const verdict = await pending;
    expect(verdict.modifiedOutput).not.toBe(PATH_LATE_OUTPUT);
  }, 60_000);
});
