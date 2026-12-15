import { describe, expect, test } from "bun:test";

import type { ShellSpec } from "@agent-harness/agent/tools/Shell";
import { failureHint, readOnlyRefusal, shellUnavailableText, withFailureHint } from "@agent-harness/agent/tools/ShellHints";

// What the model reads after a shell call that failed in a known way, or was refused: the cause and the next step, never a hint on a command that worked.

const ps5: ShellSpec = { kind: "powershell", executable: "powershell.exe", os: "Windows" };
const ps7: ShellSpec = { kind: "pwsh", executable: "pwsh", os: "Windows" };
const bash: ShellSpec = { kind: "bash", executable: "bash", os: "Linux" };

describe("failureHint", () => {
  test.each<[string, ShellSpec, string, string, RegExp]>([
    ["&& in PowerShell 5", ps5, "cd x && dir", "The token '&&' is not a valid statement separator in this version.", /no `&&`.*`;`/],
    ["cd /d in PowerShell", ps7, "cd /d C:\\x; dir", "", /workdir.*Set-Location/],
    ["dir /b in PowerShell", ps5, "dir /b docs", "Cannot find path 'C:\\b' because it does not exist.", /Get-ChildItem -Name/],
    ["rg missing in PowerShell", ps5, "rg foo", "rg : The term 'rg' is not recognized as the name of a cmdlet, function", /`rg` is not installed.*Select-String/],
    ["a program missing in bash", bash, "foo", "bash: line 1: foo: command not found", /`foo` is not installed/],
  ])("%s", (_name, shell, command, output, expected) => {
    expect(failureHint(shell, command, output)).toMatch(expected);
  });

  test("a failure it does not know gets no hint", () => {
    expect(failureHint(bash, "false", "")).toBeNull();
  });

  test("a command that worked is never given one", () => {
    expect(withFailureHint(ps5, "cd /d x", "ok", 0)).toBe("ok");
    expect(withFailureHint(ps5, "cd /d x", "bad", 1)).toContain("[hint:");
  });
});

describe("refusals and an unstartable shell", () => {
  test.each<[string, string, RegExp]>([
    ["findstr2 is not on the read-only list", "findstr2 x", /program that only reads/],
    ["a redirection writes a file", "dir > a.txt", /Drop the `>`/],
    ["git with an option before its subcommand", "git -c a=b log", /git -c/],
  ])("%s", (reason, command, how) => {
    const text = readOnlyRefusal(command, reason);
    expect(text).toContain(reason);
    expect(text).toContain(command);
    expect(text).toMatch(how);
  });

  test("an unstartable shell says it is the machine, not the command", () => {
    const text = shellUnavailableText(ps5, "C:\\w", new Error("ENOENT"));
    expect(text).toContain("ENOENT");
    expect(text).toMatch(/will fail the same way/);
  });
});
