import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { chooseShell } from "@agent-harness/agent/tools/Shell";
import { completeWindowsEnvironment, envValue, expandVariables, parseRegQuery } from "@agent-harness/agent/tools/WindowsEnvironment";

// A Windows process started with almost no environment (the managed desktop's engine) still gets a shell, with no install and no PATH.

const ROOT = "C:\\Windows";

describe("chooseShell with no PATH", () => {
  test.each<[string, (path: string) => boolean, string, string]>([
    ["Windows PowerShell by its full path", () => true, "powershell", join(ROOT, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")],
    ["cmd.exe by its full path when PowerShell is gone", () => false, "cmd", join(ROOT, "System32", "cmd.exe")],
  ])("%s", (_name, exists, kind, executable) => {
    expect(chooseShell({ platform: "win32", has: () => false, systemRoot: ROOT, exists })).toMatchObject({ kind, executable });
  });
});

describe("completeWindowsEnvironment", () => {
  const registry: Record<string, Record<string, string>> = {
    [String.raw`HKCU\Volatile Environment`]: { USERPROFILE: "C:\\Users\\a" },
    [String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`]: { Path: "%SystemRoot%\\system32;C:\\Program Files\\Git\\cmd", PATHEXT: ".EXE;.CMD" },
    [String.raw`HKCU\Environment`]: { Path: "%USERPROFILE%\\.bun\\bin", TEMP: "%USERPROFILE%\\AppData\\Local\\Temp" },
  };
  const read = (key: string): Record<string, string> => registry[key] ?? {};

  test("fills PATH from the machine and the user, expanded, after the OS folders", () => {
    const env = completeWindowsEnvironment({ SystemRoot: ROOT }, read);
    const entries = (envValue(env, "Path") ?? "").split(";");
    expect(entries.slice(0, 2)).toEqual([join(ROOT, "System32"), ROOT]);
    expect(entries).toContain("C:\\Program Files\\Git\\cmd");
    expect(entries.at(-1)).toBe("C:\\Users\\a\\.bun\\bin");
    expect(envValue(env, "TEMP")).toBe("C:\\Users\\a\\AppData\\Local\\Temp");
    expect(envValue(env, "ComSpec")).toBe(join(ROOT, "System32", "cmd.exe"));
    expect(envValue(env, "PATHEXT")).toBe(".EXE;.CMD");
  });

  test("an unreadable registry still leaves the OS folders", () => {
    expect(envValue(completeWindowsEnvironment({ SystemRoot: ROOT }, () => ({})), "Path")).toContain(join(ROOT, "System32"));
  });

  test("a process that has a PATH is left as it is", () => {
    const source = { Path: "C:\\x" };
    expect(completeWindowsEnvironment(source, read)).toBe(source);
  });
});

describe("registry text", () => {
  test("parseRegQuery reads the value lines", () => {
    const text = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %A%\\b;c\r\n    TEMP    REG_SZ    D:\\t\r\n    Count    REG_DWORD    0x1\r\n";
    expect(parseRegQuery(text)).toEqual({ Path: "%A%\\b;c", TEMP: "D:\\t" });
  });

  test("expandVariables leaves an unknown name as written", () => {
    expect(expandVariables("%a%\\%nope%", { A: "x" })).toBe("x\\%nope%");
  });
});
