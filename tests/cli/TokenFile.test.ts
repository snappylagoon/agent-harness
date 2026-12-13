import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cli } from "./Support";

const dir = mkdtempSync(join(tmpdir(), "agha-token-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (text: string): string => {
  const path = join(dir, `${Math.random().toString(36).slice(2)}.txt`);
  writeFileSync(path, text);
  return path;
};
const URL = ["--url", "http://harness.test"];

describe("--token-file", () => {
  test("is read, trimmed and never printed", async () => {
    const ran = await cli(["profile", "show", ...URL, "--token-file", file("  tok_from_file_123  \nsecond line\n")]);
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("set (from --token-file)");
    expect(ran.out).not.toContain("tok_from_file_123");
  });

  test.each([
    ["the flag beats the file", ["--token", "tok_flag_00001"], {}, "from --token)"],
    ["the file beats the environment", [], { AGENT_HARNESS_TOKEN: "tok_env_00001" }, "from --token-file)"],
  ] as const)("%s", async (_name, extra, env, expected) => {
    const ran = await cli(["profile", "show", ...URL, "--token-file", file("tok_file_00001"), ...extra], { env });
    expect(ran.out).toContain(expected);
  });

  test.each([
    ["a missing file", () => join(dir, "nope.txt"), "cannot read the --token-file"],
    ["an empty file", () => file("  \n"), "is empty"],
  ] as const)("%s is a usage error", async (_name, path, message) => {
    const { code, err } = await cli(["profile", "show", ...URL, "--token-file", path()]);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });

  test("--token-stdin reads the first line", async () => {
    const ran = await cli(["profile", "show", ...URL, "--token-stdin"], { stdin: ["tok_stdin_00001"] });
    expect(ran.out).toContain("set (from --token-stdin)");
    expect(ran.out).not.toContain("tok_stdin_00001");
  });
});
