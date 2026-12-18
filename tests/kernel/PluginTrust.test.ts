import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  CAPABILITY_POLICY,
  defaultExpiry,
  effectiveCapabilities,
  bootHarness,
  definePlugin,
  GrantStatus,
  parsePluginsConfig,
  isRefusedNow,
  PluginCapability,
  PluginTrust,
  RowSource,
  TierRule,
  tierRule,
  trustFromSource,
} from "@agent-harness/kernel";
import type { GrantState, PluginCapabilityName } from "@agent-harness/kernel";

const TIERS = Object.values(PluginTrust);

describe("trust from source", () => {
  test.each([
    ["bundled", "bundled"],
    ["path", "user"],
    ["marketplace", "marketplace"],
    ["agent", "self_edited"],
  ] as const)("%s -> %s", (source, trust) => {
    expect(trustFromSource(source)).toBe(trust);
  });
});

describe("row source in a booted kernel", () => {
  const project = mkdtempSync(join(tmpdir(), "kernel-trust-"));
  afterAll(() => rmSync(project, { recursive: true, force: true }));
  const baseUrl = pathToFileURL(`${import.meta.dir}/`).href;
  const modules = { "pkg-a": { default: definePlugin({ name: "a", capabilities: [], apply() {} }) } };

  test("snapshot trust by module and source", async () => {
    const kernel = await bootHarness({
      plugins: [
        { id: "viaPath", module: "./fixtures/CapTool.ts" },
        { id: "viaPkg", module: "pkg-a" },
        { id: "viaMarket", module: "./fixtures/CapTool.ts", source: RowSource.Marketplace },
        { id: "viaAgent", module: "./fixtures/CapTool.ts", source: RowSource.Agent },
      ],
      modules,
      baseUrl,
      reload: { cacheDir: project },
    });
    const trust = Object.fromEntries(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.trust]));
    expect(trust).toEqual({ viaPath: "user", viaPkg: "bundled", viaMarket: "marketplace", viaAgent: "self_edited" });
    await kernel.dispose();
  }, 60_000);

  test("a file row cannot claim bundled", () => {
    expect(() => parsePluginsConfig({ plugins: [{ id: "x", module: "pkg-a", source: "bundled" }] })).toThrow();
  });
});

describe("tier table", () => {
  test("every capability has all four tiers", () => {
    for (const name of Object.values(PluginCapability)) {
      expect(Object.keys(CAPABILITY_POLICY[name]).sort()).toEqual([...TIERS].sort());
    }
  });

  test.each([
    ["contribute_ui", "user", "ask_once"],
    ["contribute_ui", "self_edited", "ask_each_version"],
    ["hooks_gate", "marketplace", "ask"],
    ["network", "user", "ask"],
    ["network", "marketplace", "worker_only"],
    ["fs", "self_edited", "refused"],
    ["native", "user", "ask_high_risk"],
    ["native", "marketplace", "worker_only"],
    ["secrets", "self_edited", "refused"],
    ["replace_prompt", "marketplace", "operator_allow"],
    ["replace_prompt", "self_edited", "refused"],
    ["replace_seam", "user", "second_confirmation"],
    ["replace_seam", "marketplace", "operator_allow_second"],
    ["data", "bundled", "auto"],
  ] as const)("%s for %s is %s", (capability, trust, rule) => {
    expect(tierRule(capability, trust)).toBe(rule);
  });

  test("bundled is always auto", () => {
    for (const name of Object.values(PluginCapability)) {
      expect(tierRule(name, PluginTrust.Bundled)).toBe(TierRule.Auto);
    }
  });

  test("self_edited is never weaker than user", () => {
    const strength: Record<TierRule, number> = {
      auto: 0,
      ask_once: 1,
      ask: 1,
      ask_each_version: 2,
      ask_high_risk: 2,
      second_confirmation: 3,
      operator_allow: 4,
      operator_allow_second: 5,
      worker_only: 6,
      refused: 6,
    };
    for (const name of Object.values(PluginCapability)) {
      expect(strength[tierRule(name, PluginTrust.SelfEdited)]).toBeGreaterThanOrEqual(strength[tierRule(name, PluginTrust.User)]);
    }
  });

  test.each([
    [TierRule.Refused, true],
    [TierRule.WorkerOnly, true],
    [TierRule.Ask, false],
    [TierRule.OperatorAllow, false],
  ] as const)("isRefusedNow(%s) is %p", (rule, refused) => {
    expect(isRefusedNow(rule)).toBe(refused);
  });

  test.each([
    ["native", "user", "once"],
    ["replace_seam", "user", "once"],
    ["data", "user", "30_days"],
    ["native", "bundled", "none"],
  ] as const)("default expiry of %s for %s is %s", (capability, trust, expiry) => {
    expect(defaultExpiry(capability, trust)).toBe(expiry);
  });
});

describe("effectiveCapabilities is default closed", () => {
  const granted: GrantState = { status: GrantStatus.Granted, grantedBy: "p", grantedAt: 1, expiresAt: null, bundleHash: "h", requestId: "r" };
  const requested: GrantState = { status: GrantStatus.Requested, requestId: "r", bundleHash: "h" };
  const declared: PluginCapabilityName[] = ["data", "native", "replace_prompt"];

  test.each([
    ["no grant, user", PluginTrust.User, {}, [], []],
    ["bundled is automatic", PluginTrust.Bundled, {}, [], ["data", "native", "replace_prompt"]],
    ["a granted capability", PluginTrust.User, { data: granted }, [], ["data"]],
    ["a requested grant is not enough", PluginTrust.User, { data: requested }, [], []],
    ["operator allow lifts an ask", PluginTrust.Marketplace, {}, ["data"], ["data"]],
    ["operator allow lifts operator_allow", PluginTrust.Marketplace, {}, ["replace_prompt"], ["replace_prompt"]],
    ["operator allow does not lift worker_only", PluginTrust.Marketplace, {}, ["native"], []],
    ["operator allow does not lift refused", PluginTrust.SelfEdited, { native: granted }, ["native", "replace_prompt"], []],
  ] as const)("%s", (_label, trust, grants, allow, expected) => {
    expect(effectiveCapabilities(declared, trust, grants as never, allow as never)).toEqual(expected as never);
  });

  test("an undeclared capability is never effective", () => {
    expect(effectiveCapabilities([], PluginTrust.Bundled, {}, ["data"])).toEqual([]);
  });
});
