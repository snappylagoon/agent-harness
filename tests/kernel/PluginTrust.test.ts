import { describe, expect, test } from "bun:test";

import {
  CAPABILITY_POLICY,
  defaultExpiry,
  effectiveCapabilities,
  GrantStatus,
  isRefusedNow,
  PluginCapability,
  PluginTrust,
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
