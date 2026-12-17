import { describe, expect, test } from "bun:test";

import { CAPABILITY_SCOPES, formatCapability, parseCapability, PluginCapability } from "@agent-harness/kernel";
import type { ParsedCapability } from "@agent-harness/kernel";

describe("parseCapability", () => {
  const valid: readonly (readonly [string, string, readonly string[] | undefined, string | undefined])[] = [
    ["contribute_tools", "contribute_tools", undefined, undefined],
    ["events_publish", "events_publish", undefined, undefined],
    ["data:notes", "data", ["notes"], undefined],
    ["network:example.com", "network", ["example.com"], undefined],
    ["fs:/work:read", "fs", ["/work"], "read"],
    ["fs:/work:write", "fs", ["/work"], "write"],
    ["replace_seam:chat.system", "replace_seam", ["chat.system"], undefined],
  ];
  test.each(valid)("%s is valid", (wire, name, scope, mode) => {
    const result = parseCapability(wire);
    expect(result).toEqual({ ok: true, name, ...(scope ? { scope } : {}), ...(mode ? { mode } : {}) } as never);
    expect(formatCapability(result as ParsedCapability)).toBe(wire);
  });

  const invalid: readonly (readonly [string, string])[] = [
    ["", "unknown"],
    ["approve_for_user", "unknown"],
    ["unmount_others", "unknown"],
    ["Data:notes", "unknown"],
    ["CONTRIBUTE_TOOLS", "unknown"],
    ["data", "needs an argument"],
    ["data:", "empty argument"],
    ["data:a:b", "one argument"],
    ["contribute_tools:x", "no argument"],
    ["fs:/work", "root and a mode"],
    ["fs:/work:exec", "bad fs mode"],
    ["fs::read", "empty argument"],
  ];
  test.each(invalid)("%p is refused", (wire, reason) => {
    const result = parseCapability(wire);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toContain(reason);
  });

  test("the enum has neither never-grantable name", () => {
    const values: string[] = Object.values(PluginCapability);
    expect(values).not.toContain("approve_for_user");
    expect(values).not.toContain("unmount_others");
  });

  test("every capability has a scope row", () => {
    expect(Object.keys(CAPABILITY_SCOPES).sort()).toEqual([...Object.values(PluginCapability)].sort());
  });
});
