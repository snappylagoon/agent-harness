import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ENFORCED_CAPABILITIES, guardCtx, isRefusedNow, parseCapability, PluginCapability, PluginTrust, TierRule, tierRule } from "@agent-harness/kernel";
import type { IComputerAutomationPort, IComputerGeneration, PluginCapabilityName } from "@agent-harness/kernel";

const Computer = PluginCapability.ComputerAutomation;

describe("computer_automation (docs/PLUGIN_CAPABILITIES.md)", () => {
  test("it parses as an unscoped capability and is enforced", () => {
    expect(parseCapability(Computer)).toEqual({ ok: true, name: Computer });
    expect(ENFORCED_CAPABILITIES.has(Computer)).toBe(true);
  });

  test.each([
    [PluginTrust.Bundled, TierRule.Auto, false],
    [PluginTrust.User, TierRule.AskHighRisk, false],
    [PluginTrust.Marketplace, TierRule.WorkerOnly, true],
    [PluginTrust.SelfEdited, TierRule.Refused, true],
  ] as const)("the tier row of %s is %s (refused now: %p)", (trust, rule, refused) => {
    expect(tierRule(Computer, trust)).toBe(rule);
    expect(isRefusedNow(tierRule(Computer, trust))).toBe(refused);
  });
});

describe("the guarded ctx.computerAutomation", () => {
  const generation: IComputerGeneration = {
    check: () => undefined,
    restriction: async () => undefined,
    prepare: async () => "a1",
    await: async () => ({ id: "a1", state: { phase: "terminal" } }),
    capture: async () => ({ id: "c", sha256: "s", bytes: 1, width: 1, height: 1, mediaType: "image/png" }),
    pixels: async () => null,
    cancelAll: async () => undefined,
  };
  const port: IComputerAutomationPort = { begin: () => generation, checkSecrets: () => undefined, redact: (text) => text };
  const caller = { kind: "user", id: "u" } as never;
  const view = (effective: () => readonly PluginCapabilityName[]) => (guardCtx({ computerAutomation: port } as never, { pluginId: "p", effective }) as unknown as { computerAutomation: IComputerAutomationPort }).computerAutomation;
  const codeOf = async (work: () => unknown): Promise<unknown> => { try { await work(); } catch (error) { return (error as { code?: string }).code; } return undefined; };

  test.each([
    ["begin", (p: IComputerAutomationPort) => p.begin("s", "t")],
    ["checkSecrets", (p: IComputerAutomationPort) => p.checkSecrets("x")],
    ["redact", (p: IComputerAutomationPort) => p.redact("x")],
  ] as const)("without the grant %s refuses", async (_name, verb) => {
    expect(await codeOf(() => verb(view(() => [])))).toBe(AiErrorCode.CapabilityDenied);
  });

  test.each([
    ["check", (g: IComputerGeneration) => g.check()],
    ["restriction", (g: IComputerGeneration) => g.restriction()],
    ["prepare", (g: IComputerGeneration) => g.prepare({ callId: "c", caller, action: { kind: "screenshot" } })],
    ["await", (g: IComputerGeneration) => g.await("a1", new AbortController().signal)],
    ["capture", (g: IComputerGeneration) => g.capture("c", caller)],
    ["pixels", (g: IComputerGeneration) => g.pixels("c", caller)],
    ["cancelAll", (g: IComputerGeneration) => g.cancelAll()],
  ] as const)("a revoke acts at the next %s of a generation already begun", async (_name, verb) => {
    let held: readonly PluginCapabilityName[] = [Computer];
    const started = view(() => held).begin("s", "t") as IComputerGeneration;
    expect(await codeOf(() => verb(started))).toBeUndefined();
    held = [];
    expect(await codeOf(() => verb(started))).toBe(AiErrorCode.CapabilityDenied);
  });
});
