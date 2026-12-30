import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CliName, cliRuntime } from "@agent-harness/harnesses";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "agh-cli-"));
  made.push(dir);
  return dir;
};
const put = (folder: string, name: string): void => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), "");
};

describe("one runtime for every CLI, with no PATH", () => {
  test.each([
    { cli: CliName.ClaudeCode, parts: [".local", "bin"], file: "claude.exe" },
    { cli: CliName.Codex, parts: ["AppData", "Roaming", "npm"], file: "codex.exe" },
    { cli: CliName.Grok, parts: [".grok", "bin"], file: "grok.exe" },
    { cli: CliName.Antigravity, parts: [".gemini", "bin"], file: "agy.exe" },
    { cli: CliName.Pi, parts: [".local", "bin"], file: "pi.exe" },
    { cli: CliName.OpenCode, parts: [".opencode", "bin"], file: "opencode.exe" },
  ])("$cli is found in its installer's folder (Windows)", ({ cli, parts, file }) => {
    const root = home();
    put(join(root, ...parts), file);
    expect(cliRuntime(cli, { source: { USERPROFILE: root }, platform: "win32" }).command).toEqual([join(root, ...parts, file)]);
  });

  test("a later install is seen: the lookup is not captured", () => {
    const root = home();
    const source = { USERPROFILE: root };
    expect(cliRuntime(CliName.Grok, { source, platform: "win32" }).command).toBeNull();
    put(join(root, ".local", "bin"), "grok.exe");
    expect(cliRuntime(CliName.Grok, { source, platform: "win32" }).command).not.toBeNull();
  });

  test.skipIf(process.platform === "win32")("a CLI on the given PATH is found (posix)", () => {
    const bin = home();
    put(bin, "codex");
    expect(cliRuntime(CliName.Codex, { source: { PATH: bin, HOME: bin }, platform: "linux" }).command).toEqual([join(bin, "codex")]);
  });

  test("the environment is an allow list: no key or token reaches a CLI", () => {
    const { env } = cliRuntime(CliName.Codex, {
      source: { USERPROFILE: "u", CODEX_HOME: "profile", OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k", GEMINI_API_KEY: "k", XAI_API_KEY: "k", AWS_SECRET_ACCESS_KEY: "k", GITHUB_TOKEN: "k" },
      platform: "win32",
    });
    expect(env.CODEX_HOME).toBe("profile");
    expect(Object.keys(env).filter((name) => /KEY|TOKEN|SECRET/i.test(name))).toEqual([]);
  });

  test("a profile folder defaults under the home folder", () => {
    expect(cliRuntime(CliName.Codex, { source: { USERPROFILE: "/home/u" }, platform: "win32" }).env.CODEX_HOME).toBe(join("/home/u", ".codex"));
  });
});
