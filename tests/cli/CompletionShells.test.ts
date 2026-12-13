import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { COMMANDS, completionScript } from "@agent-harness/cli";

import { cli } from "./Support";

const groups = [...new Set(COMMANDS.map((c) => c.path[0]!))];

describe("completion scripts", () => {
  test.each(["bash", "zsh", "fish", "pwsh"])("%s names every group and the global flags", (shell) => {
    const script = completionScript(shell, COMMANDS);
    for (const group of groups) {
      expect(script).toContain(group);
    }
    for (const flag of ["--json", "--token-file", "--token-stdin", "--no-input", "--quiet"]) {
      expect(script).toContain(flag);
    }
  });

  test("fish completes per sub-word for both program names", () => {
    const script = completionScript("fish", COMMANDS);
    expect(script).toContain("function __agha_words");
    expect(script).toContain("complete -c agha -f -n");
    expect(script).toContain(`complete -c ${HARNESS_NAME} -f -n`);
  });

  test("the command prints fish and rejects an unknown shell", async () => {
    expect((await cli(["completion", "fish"])).out).toContain("complete -c agha");
    const bad = await cli(["completion", "tcsh"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("bash, zsh, fish, pwsh");
  });
});
