import { describe, expect, test } from "bun:test";

import { CliHarness } from "@agent-harness/agent/harness/cli/index";
import { AMBIENT_LOGIN, cliEnvironment } from "@agent-harness/agent/harness/cli/Environment";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { CLAUDE_CODE_CAPABILITIES } from "@agent-harness/harnesses";
import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/index";
import { SIGNED_OUT_MESSAGE, cliHarness } from "@agent-harness/plugin-harnesses/Cli";

// The ambient route (no model) runs on the person's own login: the host's keys and cloud switches are not copied into the child.

const HOST = {
  PATH: "/bin",
  HOME: "/home/p",
  CLAUDE_CONFIG_DIR: "/home/p/.claude",
  ANTHROPIC_API_KEY: "sk-a",
  ANTHROPIC_BASE_URL: "https://x",
  ANTHROPIC_MODEL: "m",
  CLAUDE_CODE_USE_BEDROCK: "1",
  CLAUDE_CODE_USE_VERTEX: "1",
  AWS_ACCESS_KEY_ID: "id",
  AWS_REGION: "eu-west-1",
  OPENAI_API_KEY: "sk-o",
};

describe("the ambient login environment", () => {
  test.each(["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "AWS_ACCESS_KEY_ID", "AWS_REGION", "OPENAI_API_KEY"])(
    "%s is not copied",
    (name) => {
      expect(cliEnvironment(null, { names: AMBIENT_LOGIN, source: HOST })[name]).toBeUndefined();
    },
  );

  test.each(["PATH", "HOME", "CLAUDE_CONFIG_DIR"])("%s is copied", (name) => {
    expect(cliEnvironment(null, { names: AMBIENT_LOGIN, source: HOST })[name]).toBe(HOST[name as keyof typeof HOST]);
  });
});

describe("a CLI harness's environment", () => {
  const harness = (config: Record<string, unknown>) => new CliHarness(new ClaudeCodeBinding(), { cwd: ".", ...config });

  test("without an env, the ambient names only", () => {
    process.env.ANTHROPIC_API_KEY = "sk-test-host";
    try {
      expect(harness({}).env.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  test("an env the caller gives wins, key included", () => {
    expect(harness({ env: { ANTHROPIC_API_KEY: "sk-given" } }).env).toEqual({ ANTHROPIC_API_KEY: "sk-given" });
  });
});

describe("claude_code on the plugin", () => {
  const plugin = {} as never;

  test("naming the harness with no model is allowed without allowAmbientLogin", () => {
    expect(() => cliHarness(new ClaudeCodeBinding(), {}, plugin, { ambientWhenNamed: true })).not.toThrow();
  });

  test("a row that is not named for it still refuses an unintended ambient run", () => {
    expect(() => cliHarness(new ClaudeCodeBinding(), {}, plugin)).toThrow("ambient");
  });

  test("capabilities: our approvals held, a cli and a filesystem needed", () => {
    expect(CLAUDE_CODE_CAPABILITIES.approvals).toBe("hold");
    expect([...CLAUDE_CODE_CAPABILITIES.needs].sort()).toEqual(["cli", "filesystem"]);
  });

  test.each([
    ["signed out: the turn is refused with the sign in message", true, { code: AiErrorCode.CliSignedOut, message: SIGNED_OUT_MESSAGE("claude_code") }],
    ["signed in: it runs", false, null],
  ])("%s", async (_name, out, expected) => {
    const harness = cliHarness(new ClaudeCodeBinding(), {}, plugin, { ambientWhenNamed: true, signedOut: async () => out });
    const preflight = (harness as unknown as { preflight: () => Promise<unknown> }).preflight;
    expect(await preflight()).toEqual(expected);
    expect(SIGNED_OUT_MESSAGE("claude_code")).toContain("Settings > Harnesses");
  });

  test("a turn with a model is not probed", () => {
    const harness = cliHarness(new ClaudeCodeBinding(), { model: "p:m" }, plugin, { signedOut: async () => true });
    expect((harness as unknown as { preflight: unknown }).preflight).toBeNull();
  });
});
