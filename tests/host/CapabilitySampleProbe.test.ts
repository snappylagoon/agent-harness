import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType, MemoryBus, PluginAuditKind } from "@agent-harness/event-bus";
import type { PluginAuditPayload } from "@agent-harness/event-bus";
import { PluginCapability, PluginTrust, bootHarness, legacyCapabilitiesWarning } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { PluginAudit } from "@agent-harness/host/PluginAudit";
import { PluginGrants } from "@agent-harness/host/PluginGrants";
import { listPluginAudit } from "@agent-harness/host/methods/PluginAuditList";
import { PROBE_ALLOWED, PROBE_RESULT_KEY } from "../../packages/plugin-capability-sample/src/Probe";
import type { IProbeResult } from "../../packages/plugin-capability-sample/src/Probe";
import { SamplePlugin } from "../../packages/plugin-capability-sample/src/Names";
import { Scope, eventTypeScope } from "@agent-harness/protocol";

// The denial path of the capability sample (docs/specs/2026-12-18-plugin-sample-proof-plan.md, "The denial path"): the probe is bundled and
// declares only hooks_observe; a bundled fixture declares no capabilities (the legacy rule). One boot, read many ways.
// Seam difference 2: a refusal during `apply` is recorded before the host holds its kernel (`kernelRef` is set after boot), so the fact has an empty
// `tier` and `code_hash`; the test does not assert them.
// Seam difference from the plan: a booted plugin's ctx is not wrapped for `ctx.pluginEvents` and `ctx.data` (`guardCtx` is not applied by the
// kernel), so those two tries are not refused with `capability_denied` and the probe leaves two audit facts, not four.

const Probe = SamplePlugin.ProbeName;
const LEGACY = "capability-sample-legacy";
const project = mkdtempSync(join(tmpdir(), "capability-probe-"));
const g = globalThis as Record<string, unknown>;
const warnings: string[] = [];
const originalWarn = console.warn;
const facts: PluginAuditPayload[] = [];
let kernel: IKernel;
let grants: PluginGrants;

beforeAll(async () => {
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  const legacy = (await import("./fixtures/CapabilitySampleLegacy")) as object;
  let kernelRef: IKernel | undefined;
  const plugins = () => kernelRef?.snapshot().plugins ?? [];
  const audit = new PluginAudit({ publish: async (data) => void facts.push(data), now: () => 5, plugins });
  grants = new PluginGrants({ withStore: async () => undefined, plugins, now: () => 5, audit });
  kernel = await bootHarness({
    plugins: [
      { id: Probe, module: pathToFileURL(join(import.meta.dir, "../../packages/plugin-capability-sample/src/Probe.ts")).href },
      { id: LEGACY, module: "held:legacy" },
    ],
    modules: { "held:legacy": legacy },
    // the probe is a file row: the tier is bundled because the host names it so (a workspace specifier is how the app mounts it)
    grants: { get: (id, hash, wire) => grants.get(id, hash, wire), trust: () => PluginTrust.Bundled },
    onCapabilityDenied: audit.denied,
    baseUrl: pathToFileURL(`${import.meta.dir}/`).href,
    reload: { cacheDir: project },
  });
  kernelRef = kernel;
  await audit.flush();
}, 60_000);

afterAll(async () => {
  console.warn = originalWarn;
  await kernel?.dispose();
  delete g[PROBE_RESULT_KEY];
  delete g["capSampleLegacy"];
  rmSync(project, { recursive: true, force: true });
});

const result = (): IProbeResult => g[PROBE_RESULT_KEY] as IProbeResult;
const legacyResult = () => g["capSampleLegacy"] as { turnTools: string; contribute: Record<string, string> };
const denied = (plugin: string) => facts.filter((fact) => fact.kind === PluginAuditKind.CapabilityDenied && fact.plugin === plugin);

describe("the probe (X1, E5, D4)", () => {
  test("it mounts active", () => {
    expect(kernel.snapshot().plugins.find((row) => row.id === Probe)?.status).toBe("active");
  });

  test.each([
    ["the observer on post_tool_use is allowed", () => result().observe, PROBE_ALLOWED],
    ["turn tools are refused", () => result().turnTools, AiErrorCode.CapabilityDenied],
    ["a gate hook is refused", () => result().gate, AiErrorCode.CapabilityDenied],
    ["events publish is not refused by the bare ctx (no events service in this boot: a plain Error)", () => result().events, "Error"],
    ["a data collection is not refused by the bare ctx (no data service in this boot: a plain Error)", () => result().data, "Error"],
  ] as const)("%s", (_name, got, expected) => {
    expect(got()).toBe(expected);
  });
});

describe("what the host shows of the probe (X2)", () => {
  test("trust bundled, one capability, granted and enforced, no turn_tools", () => {
    const row = kernel.snapshot().plugins.find((plugin) => plugin.id === Probe);
    expect(row?.trust).toBe(PluginTrust.Bundled);
    const rows = grants.rowsOf(Probe);
    expect(rows.map((one) => one.capability)).toEqual([PluginCapability.HooksObserve]);
    expect(rows[0]).toMatchObject({ state: "granted", enforced: true });
  });
});

describe("the audit of the probe (X3, X3b)", () => {
  test("one fact per refused use, with the actor, and only the documented keys", () => {
    const refused = denied(Probe);
    expect(refused.map((fact) => fact.capability).sort()).toEqual([PluginCapability.HooksGate, PluginCapability.TurnTools]);
    for (const fact of refused) {
      expect(fact).toMatchObject({ actor: Probe });
      expect(Object.keys(fact).sort()).toEqual(["actor", "at", "capability", "code_hash", "kind", "plugin", "tier"]);
    }
  });

  test("plugins.audit.list gives the same facts as five-field rows; the event type needs config:admin", async () => {
    const bus = new MemoryBus();
    for (const fact of denied(Probe)) {
      await bus.publish({ type: EventType.PluginAudit, source: "host", subject: Probe, data: { ...fact, tenant: "t1" } });
    }
    const rows = await listPluginAudit({ tenant: "t1", bus: async () => bus }, { caller: { id: "svc" } as never });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(["at", "capability", "kind", "plugin", "tier"]);
    }
    expect(eventTypeScope(EventType.PluginAudit)).toBe(Scope.ConfigAdmin);
  });
});

describe("a bundled plugin with no capabilities field (X4, T8)", () => {
  test("one legacy warning", () => {
    expect(warnings.filter((line) => line === legacyCapabilitiesWarning(LEGACY))).toHaveLength(1);
  });

  test("the six contribute_* registrations work", () => {
    expect(legacyResult().contribute).toEqual({ tools: "ok", skills: "ok", agents: "ok", commands: "ok", ui: "ok", prompts: "ok" });
  });

  test("contribute_tools does not allow registerTurnTools, and the refusal is audited", () => {
    expect(legacyResult().turnTools).toBe(AiErrorCode.CapabilityDenied);
    expect(denied(LEGACY).map((fact) => fact.capability)).toEqual([PluginCapability.TurnTools]);
  });
});
