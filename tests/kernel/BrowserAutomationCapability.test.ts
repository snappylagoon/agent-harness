import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ENFORCED_CAPABILITIES, guardCtx, isRefusedNow, parseCapability, PluginCapability, PluginTrust, TierRule, tierRule } from "@agent-harness/kernel";
import type { IBrowserAutomationPort, IBrowserGeneration, PluginCapabilityName } from "@agent-harness/kernel";

const Browser = PluginCapability.BrowserAutomation;

describe("browser_automation (docs/PLUGIN_CAPABILITIES.md)", () => {
  test("it parses as an unscoped capability and is enforced", () => {
    expect(parseCapability("browser_automation")).toEqual({ ok: true, name: "browser_automation" });
    expect(ENFORCED_CAPABILITIES.has(Browser)).toBe(true);
  });

  test.each([
    [PluginTrust.Bundled, TierRule.Auto, false],
    [PluginTrust.User, TierRule.AskHighRisk, false],
    [PluginTrust.Marketplace, TierRule.WorkerOnly, true],
    [PluginTrust.SelfEdited, TierRule.Refused, true],
  ] as const)("the tier row of %s is %s (refused now: %p)", (trust, rule, refused) => {
    expect(tierRule(Browser, trust)).toBe(rule);
    expect(isRefusedNow(tierRule(Browser, trust))).toBe(refused);
  });
});

describe("the guarded ctx.browserAutomation", () => {
  const calls: string[] = [];
  const generation: IBrowserGeneration = {
    check: () => { calls.push("check"); },
    restriction: async () => undefined,
    prepare: async () => "a1",
    await: async () => ({ id: "a1", state: { phase: "terminal" } }),
    capture: async () => ({ id: "c", sha256: "s", bytes: 1, width: 1, height: 1, mediaType: "image/png" }),
    cancelAll: async () => undefined,
  };
  const port: IBrowserAutomationPort = { begin: () => generation, checkSecrets: () => undefined, redact: (text) => text };
  const caller = { kind: "user", id: "u" } as never;
  const view = (effective: () => readonly PluginCapabilityName[]) => (guardCtx({ browserAutomation: port } as never, { pluginId: "p", effective }) as unknown as { browserAutomation: IBrowserAutomationPort }).browserAutomation;
  const codeOf = (work: () => unknown): unknown => { try { work(); } catch (error) { return (error as { code?: string }).code; } return undefined; };

  test("without the grant every verb refuses", () => {
    const port = view(() => []);
    expect(codeOf(() => port.begin("s", "t"))).toBe(AiErrorCode.CapabilityDenied);
    expect(codeOf(() => port.checkSecrets("x"))).toBe(AiErrorCode.CapabilityDenied);
    expect(codeOf(() => port.redact("x"))).toBe(AiErrorCode.CapabilityDenied);
  });

  test("a revoke acts at the next verb, also on a generation already begun", async () => {
    let held: readonly PluginCapabilityName[] = [Browser];
    const guarded = view(() => held);
    const started = guarded.begin("s", "t") as IBrowserGeneration;
    expect(await started.prepare({ callId: "c", caller, action: { kind: "open" } })).toBe("a1");
    held = [];
    expect(codeOf(() => started.check())).toBe(AiErrorCode.CapabilityDenied);
    expect(codeOf(() => guarded.begin("s", "t"))).toBe(AiErrorCode.CapabilityDenied);
    await expect(Promise.resolve().then(() => started.cancelAll())).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
  });
});
