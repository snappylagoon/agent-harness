import { describe, expect, test } from "bun:test";

import { browserProfiles } from "@agent-harness/protocol";

import { SERVER, cli } from "./Support";

const MODES = browserProfiles["browser_profiles.put"].params.shape.mode.options;

const profile = (mode: string) => ({
  id: "allowlist",
  name: "Allowlist",
  description: "",
  mode,
  patterns: [],
  revision: "abc123def456",
  created_at: null,
  updated_at: null,
});

describe("browser-profiles mode input", () => {
  test.each(MODES)("put sends %s from the public method contract", async (mode) => {
    const run = await cli(["browser-profiles", "put", "Allowlist", "--mode", mode, ...SERVER], {
      script: { "browser_profiles.put": { profile: profile(mode) } },
    });
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.fake.calls).toHaveLength(1);
    expect(run.fake.calls[0]).toMatchObject({ method: "browser_profiles.put", params: { name: "Allowlist", mode, patterns: [] } });
  });

  test.each([
    [["browser-profiles", "put", "Allowlist", ...SERVER]],
    [["browser-profiles", "put", "Allowlist", "--mode", "allow-list", ...SERVER]],
    [["browser-profiles", "put", "Allowlist", "--mode", "ALLOW_LIST", ...SERVER]],
    [["browser-profiles", "put", "Allowlist", "--mode", "", ...SERVER]],
  ])("%j is a usage error and makes no call", async (argv) => {
    const run = await cli(argv, { script: {} });
    expect(run.code).toBe(2);
    expect(run.err).toContain(`--mode is required and is one of: ${MODES.join(", ")}`);
    expect(run.fake.calls).toEqual([]);
  });

  test("put help names the modes from the public method contract", async () => {
    const run = await cli(["browser-profiles", "put", "--help"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain(`--mode`);
    expect(run.out).toContain(MODES.join(" or "));
  });
});
