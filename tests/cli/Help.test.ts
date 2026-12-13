import { describe, expect, test } from "bun:test";

import { cli } from "./Support";

describe("group help", () => {
  test.each([
    [["sessions"], ["agha sessions:", "sessions ls", "sessions show <session-id>"]],
    [["sessions", "settings"], ["agha sessions settings:", "sessions settings show", "sessions settings set"]],
    [["sessions", "--help"], ["sessions rm <session-id>"]],
    [["help", "sessions"], ["agha sessions:"]],
  ] as const)("%j lists the commands and exits 0", async (argv, substrings) => {
    const { code, out, err } = await cli(argv);
    expect(code).toBe(0);
    expect(err).toBe("");
    for (const text of substrings) {
      expect(out).toContain(text);
    }
  });

  test("a path that is no group is still a usage error", async () => {
    const { code, err } = await cli(["sessions", "bogus"]);
    expect(code).toBe(2);
    expect(err).toContain("sessions bogus is not a command");
  });
});

describe("top help", () => {
  test("has a heading per group, the aliases and the pointers", async () => {
    const { code, out } = await cli(["--help"]);
    expect(code).toBe(0);
    for (const text of ["General:", "Sessions:", "Turns:", "Aliases: list = ls, delete = rm, get = show", "agha --version", "agha help <command>", "bash|zsh|fish|pwsh"]) {
      expect(out).toContain(text);
    }
  });
});
