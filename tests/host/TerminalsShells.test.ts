import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core";
import { detectShells, parseWslList, pickShell, shellLaunch, wslPath } from "@agent-harness/host/terminals/Shells";
import type { ShellProbe } from "@agent-harness/host/terminals/Shells";
import { chooseShell, shellArgv } from "@agent-harness/agent/tools/Shell";

// Shell detection as pure tables: a probe says what the machine has, for Windows and for POSIX.

const probe = (platform: NodeJS.Platform, present: readonly string[], env: Record<string, string> = {}, distros: readonly string[] = []): ShellProbe => {
  const lower = present.map((path) => path.toLowerCase());
  return {
    platform,
    env,
    which: (program) => present.find((path) => path.toLowerCase().replace(/\.exe$/, "").split(/[\\/]/).pop() === program) ?? null,
    exists: (path) => lower.includes(path.toLowerCase()),
    wslDistros: () => distros,
  };
};

const WINENV = { SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files", ComSpec: "C:\\Windows\\System32\\cmd.exe" };
const PS5 = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

const ids = (shells: ReturnType<typeof detectShells>): string[] => shells.map((shell) => shell.id);

describe("detectShells on Windows", () => {
  test.each([
    ["Windows PowerShell and cmd only", [PS5], [], ["powershell", "cmd"]],
    ["pwsh 7 first", [PS5, "C:\\Program Files\\PowerShell\\7\\pwsh.exe"], [], ["pwsh", "powershell", "cmd"]],
    ["Git Bash from the Git install", [PS5, "C:\\Program Files\\Git\\bin\\bash.exe"], [], ["powershell", "git_bash", "cmd"]],
    ["the System32 WSL launcher is not Git Bash", [PS5, "C:\\Windows\\System32\\bash.exe"], [], ["powershell", "cmd"]],
    ["MSYS2 bash on the PATH is not Git Bash", [PS5, "C:\\msys64\\usr\\bin\\bash.exe"], [], ["powershell", "cmd"]],
    ["WSL distros", [PS5, "C:\\Windows\\System32\\wsl.exe"], ["Ubuntu", "Debian"], ["powershell", "cmd", "wsl:Ubuntu", "wsl:Debian"]],
    ["no wsl.exe, no distros", [PS5], ["Ubuntu"], ["powershell", "cmd"]],
  ] as const)("%s", (_name, present, distros, expected) => {
    expect(ids(detectShells(probe("win32", present, WINENV, distros)))).toEqual([...expected]);
  });

  test("Git Bash is found through git on the PATH, and a shell is started interactive", () => {
    const shells = detectShells(probe("win32", [PS5, "D:\\Tools\\Git\\cmd\\git.exe", "D:\\Tools\\Git\\bin\\bash.exe"], WINENV));
    const bash = shells.find((shell) => shell.id === "git_bash");
    expect(bash?.executable).toBe("D:\\Tools\\Git\\bin\\bash.exe");
    expect(shells.flatMap((shell) => shell.args)).not.toContain("-NonInteractive");
    expect(shells.find((shell) => shell.id === "powershell")?.interruptKillsChildren).toBe(true);
  });
});

describe("detectShells on POSIX", () => {
  test.each([
    ["the login shell first, then the rest", ["/bin/zsh", "/usr/bin/bash", "/bin/sh"], { SHELL: "/bin/zsh" }, ["zsh", "bash", "sh"]],
    ["bash and sh without a login shell", ["/usr/bin/bash", "/bin/sh"], {}, ["bash", "sh"]],
    ["fish", ["/usr/bin/fish", "/bin/sh"], { SHELL: "/usr/bin/fish" }, ["fish", "sh"]],
  ] as const)("%s", (_name, present, env, expected) => {
    expect(ids(detectShells(probe("linux", present, env)))).toEqual([...expected]);
  });
});

describe("pickShell", () => {
  const shells = detectShells(probe("win32", [PS5], WINENV));
  test("the default is the first, a named one is found, an unknown one is refused", () => {
    expect(pickShell(shells).id).toBe("powershell");
    expect(pickShell(shells, "cmd").id).toBe("cmd");
    expect(() => pickShell(shells, "zsh")).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalShellNotFound }));
    expect(() => pickShell(shells, "fish")).toThrow(/the shells here are: powershell, .*Leave the shell argument out/);
    expect(pickShell(detectShells(probe("win32", [PS5, "C:\\Program Files\\Git\\bin\\bash.exe"], WINENV)), "bash").id).toBe("git_bash");
    expect(() => pickShell([], undefined)).toThrow(expect.objectContaining({ code: AiErrorCode.TerminalShellNotFound }));
  });
});

describe("WSL", () => {
  test.each([
    ["C:\\Users\\me\\proj", "/mnt/c/Users/me/proj"],
    ["d:/code", "/mnt/d/code"],
    ["E:\\", "/mnt/e"],
    ["\\\\server\\share\\x", "//server/share/x"],
    ["/already/posix", "/already/posix"],
  ])("%s", (windows, wsl) => {
    expect(wslPath(windows)).toBe(wsl);
  });

  test("a distro starts with -d and --cd, and the list is read from UTF-16", () => {
    const [shell] = detectShells(probe("win32", [PS5, "C:\\Windows\\System32\\wsl.exe"], WINENV, ["Ubuntu"])).filter((one) => one.kind === "wsl");
    expect(shellLaunch(shell!, "C:\\p")).toEqual({ file: shell!.executable, args: ["-d", "Ubuntu", "--cd", "/mnt/c/p"] });
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Ubuntu\r\n\r\nDebian\r\n", "utf16le")]);
    expect(parseWslList(utf16)).toEqual(["Ubuntu", "Debian"]);
  });
});

describe("the kinds of the one-command shell are unchanged", () => {
  test("chooseShell still picks pwsh, powershell, cmd, bash, sh and the new kinds run a command", () => {
    expect(chooseShell({ platform: "win32", has: (program) => program === "pwsh" }).kind).toBe("pwsh");
    expect(chooseShell({ platform: "win32", has: () => false }).kind).toBe("cmd");
    expect(chooseShell({ platform: "linux", has: (program) => program === "bash" }).kind).toBe("bash");
    expect(shellArgv({ kind: "git_bash", executable: "bash.exe", os: "Windows" }, "ls")).toEqual(["bash.exe", "-c", "ls"]);
    expect(shellArgv({ kind: "wsl", executable: "wsl.exe", os: "Windows" }, "ls")).toEqual(["wsl.exe", "--", "bash", "-c", "ls"]);
  });
});
