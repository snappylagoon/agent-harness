import { expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PluginCapability, PluginTrust, canonicalCapability, formatCapability, parseCapability, requireCapability, effectiveSetOf } from "@agent-harness/kernel";

const pairs = [
  [PluginCapability.DelegateOptions, PluginCapability.AssignmentOptions],
  [PluginCapability.SpawnDelegates, PluginCapability.SpawnSubagents],
] as const;

test.each(pairs)("%s aliases %s and rejects arguments", (legacy, current) => {
  expect(parseCapability(legacy)).toEqual({ ok: true, name: legacy });
  expect(canonicalCapability(legacy)).toBe(current);
  expect(formatCapability({ ok: true, name: legacy })).toBe(legacy);
  expect(parseCapability(current)).toEqual({ ok: true, name: current });
  expect(parseCapability(`${legacy}:extra`).ok).toBe(false);
});

test.each(pairs)("%s and %s enforce the same capability", (legacy, current) => {
  for (const [declared, granted] of [[legacy, current], [current, legacy]]) {
    expect(() => requireCapability({ pluginId: "p", effective: [granted!] }, declared!)).not.toThrow();
  }
  expect(() => requireCapability({ pluginId: "p", effective: [] }, current)).toThrow(expect.objectContaining({ code: AiErrorCode.CapabilityDenied }));
});

test.each([PluginCapability.SpawnDelegates, PluginCapability.SpawnSubagents])("%s stays bundled-only", (name) => {
  expect(effectiveSetOf({ pluginId: "p", plugin: { capabilities: [name] }, trust: PluginTrust.User, operatorAllow: [name] })).toEqual([]);
});
