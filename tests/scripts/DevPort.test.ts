import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

type Overlay = { build: { devUrl: string }; app: { security: { devCsp: string } } };
const { DEFAULT_DEV_PORT, devPort, tauriDevOverlay } = (await import(`../../apps/${HARNESS_NAME}-app/DevPort`)) as {
  DEFAULT_DEV_PORT: number;
  devPort: (env: Record<string, string | undefined>) => number;
  tauriDevOverlay: (port: number) => Overlay;
};

describe("devPort", () => {
  test.each([
    [undefined, 1420],
    ["", 1420],
    ["1431", 1431],
  ])("AGENT_HARNESS_DEV_PORT=%p gives %p", (value, expected) => {
    expect(devPort({ AGENT_HARNESS_DEV_PORT: value })).toBe(expected);
  });

  test.each(["abc", "0", "70000", "14.5"])("rejects %p and names the variable and the value", (value) => {
    expect(() => devPort({ AGENT_HARNESS_DEV_PORT: value })).toThrow(`AGENT_HARNESS_DEV_PORT must be an integer from 1 to 65535, got "${value}"`);
  });
});

describe("tauriDevOverlay", () => {
  test("moves devUrl and every devCsp origin to the port", () => {
    const { build, app } = tauriDevOverlay(1431);
    expect(build.devUrl).toBe("http://localhost:1431");
    expect(app.security.devCsp).toContain("http://localhost:1431 ws://localhost:1431");
    expect(app.security.devCsp).not.toContain("1420");
  });

  test("for the default port equals tauri.conf.json (no drift)", () => {
    const conf = JSON.parse(readFileSync(new URL(`../../apps/${HARNESS_NAME}-app/src-tauri/tauri.conf.json`, import.meta.url), "utf8"));
    const { build, app } = tauriDevOverlay(DEFAULT_DEV_PORT);
    expect(build.devUrl).toBe(conf.build.devUrl);
    expect(app.security.devCsp).toBe(conf.app.security.devCsp);
  });
});
