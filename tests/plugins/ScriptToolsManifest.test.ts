import { describe, expect, test } from "bun:test";

import { SKILL_NAME_RULE, parseManifest, toolHash, verifyHash } from "@agent-harness/plugin-script-tools/Manifest";
import type { ToolManifest } from "@agent-harness/plugin-script-tools/Manifest";

const ENTRY = "echo hi\n";
const base = (): Omit<ToolManifest, "sha256"> => ({
  name: "say-hi",
  description: "Says hi",
  interpreter: "bash",
  entry: "run.sh",
  args_schema: { type: "object", properties: {} },
  timeout_seconds: 30,
  env: [],
  permissions: { access: "read", network: false },
  version: 1,
  created_by: "model",
  created_at: "2026-12-17T10:00:00.000Z",
});
const sealed = (patch: Record<string, unknown> = {}): string => {
  const m = { ...base(), ...patch } as Omit<ToolManifest, "sha256">;
  return JSON.stringify({ ...m, sha256: toolHash(m, ENTRY) });
};

describe("tool manifest", () => {
  test.each([
    ["valid", {}, null],
    ["name with capitals", { name: "Say" }, "name"],
    ["unknown interpreter", { interpreter: "ruby" }, "interpreter"],
    ["entry escapes", { entry: "../x.sh" }, "entry"],
    ["entry absolute", { entry: "/etc/passwd" }, "entry"],
    ["args schema not an object", { args_schema: { type: "string" } }, "args_schema"],
    ["timeout over the cap", { timeout_seconds: 601 }, "timeout_seconds"],
    ["env value, not a name", { env: ["KEY=secret"] }, "env"],
    ["version zero", { version: 0 }, "version"],
  ] as const)("%s", (_label, patch, bad) => {
    if (bad === null) {
      expect(parseManifest(sealed(patch)).name).toBe("say-hi");
    } else {
      expect(() => parseManifest(sealed(patch))).toThrow(bad);
    }
  });

  test("not JSON is refused", () => {
    expect(() => parseManifest("{")).toThrow("not JSON");
  });

  test.each([
    ["say-hi", true],
    ["a", true],
    ["Say", false],
    ["say--hi", false],
    ["-say", false],
    ["1say", false],
    ["say_hi", false],
  ])("name %s", (name, ok) => {
    expect(SKILL_NAME_RULE.test(name)).toBe(ok);
  });

  test("the hash is stable, and changes with the entry or the manifest", () => {
    const m = base();
    const hash = toolHash(m, ENTRY);
    expect(toolHash({ ...m, permissions: { network: false, access: "read" } }, ENTRY)).toBe(hash);
    expect(toolHash(m, `${ENTRY}#`)).not.toBe(hash);
    expect(toolHash({ ...m, description: "other" }, ENTRY)).not.toBe(hash);
  });

  test("a tampered hash or entry fails the check", () => {
    const manifest = parseManifest(sealed());
    expect(verifyHash(manifest, ENTRY)).toBe(true);
    expect(verifyHash({ ...manifest, sha256: "0".repeat(64) }, ENTRY)).toBe(false);
    expect(verifyHash(manifest, "rm -rf /")).toBe(false);
  });
});
