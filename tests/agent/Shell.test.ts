import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OutputCap, SHELL_ENV, cachedShell, chooseShell, resetShellCache, detachedIdiom, killTree, describeShell, runShell, scrubbedEnvironment, shellArgv } from "@agent-harness/agent/tools/Shell";
import type { ShellHost, ShellKind, ShellSpec } from "@agent-harness/agent/tools/Shell";


const host = (platform: NodeJS.Platform, ...installed: string[]): ShellHost => ({ platform, has: (program) => installed.includes(program) });

describe("detachedIdiom", () => {
  test.each<[ShellKind, string]>([
    ["bash", "nohup <command> > <log> 2>&1 &"],
    ["pwsh", "Start-Process -WindowStyle Hidden -FilePath cmd.exe -ArgumentList '/c <command> > <log> 2>&1'"],
    ["cmd", "start /b <command> > <log> 2>&1"],
  ])("%s", (kind, idiom) => {
    expect(detachedIdiom({ kind, executable: kind, os: "X" })).toBe(idiom);
  });
});

describe("chooseShell", () => {
  test.each<[string, ShellHost, ShellKind, string]>([
    ["linux with bash", host("linux", "bash", "sh"), "bash", "bash"],
    ["linux without bash", host("linux", "sh"), "sh", "sh"],
    ["macOS with bash", host("darwin", "bash"), "bash", "bash"],
    ["windows with pwsh", host("win32", "pwsh", "powershell"), "pwsh", "pwsh"],
    ["windows with powershell only", host("win32", "powershell"), "powershell", "powershell.exe"],
    ["windows with neither", host("win32"), "cmd", "cmd.exe"],
  ])("%s", (_name, where, kind, executable) => {
    expect(chooseShell(where)).toMatchObject({ kind, executable });
  });

  test("the OS is named as the model reads it", () => {
    expect([chooseShell(host("linux")).os, chooseShell(host("darwin")).os, chooseShell(host("win32")).os]).toEqual(["Linux", "macOS", "Windows"]);
    expect(describeShell(chooseShell(host("win32", "pwsh")))).toBe("PowerShell 7 (`pwsh`) on Windows");
  });
});

describe("chooseShell on Windows with Git Bash", () => {
  const PF = "C:\\Program Files";
  const GIT = `${PF}\\Git\\bin\\bash.exe`;
  const GIT86 = "C:\\Program Files (x86)\\Git\\bin\\bash.exe";
  const WSL = "C:\\Windows\\System32\\bash.exe";
  const win = (files: readonly string[], installed: readonly string[] = [], env: Record<string, string> = {}, git: string | null = null): ShellHost => ({
    platform: "win32",
    has: (program) => installed.includes(program),
    which: (program) => (program === "git" ? git : null),
    exists: (path) => files.includes(path),
    systemRoot: "C:\\Windows",
    env: { ProgramFiles: PF, "ProgramFiles(x86)": "C:\\Program Files (x86)", ...env },
  });

  test.each<[string, ShellHost, ShellKind, string]>([
    ["Git Bash in ProgramFiles", win([GIT]), "git_bash", GIT],
    ["Git Bash only under ProgramFiles(x86)", win([GIT86]), "git_bash", GIT86],
    ["Git Bash found through git on PATH", win(["D:\\Tools\\Git\\bin\\bash.exe"], [], {}, "D:\\Tools\\Git\\cmd\\git.exe"), "git_bash", "D:\\Tools\\Git\\bin\\bash.exe"],
    ["only the WSL launcher in System32, with pwsh", win([WSL], ["pwsh", "powershell"]), "pwsh", "pwsh"],
    ["only the WSL launcher in System32, with powershell", win([WSL], ["powershell"]), "powershell", "powershell.exe"],
    ["nothing at all", win([]), "cmd", "C:\\Windows\\System32\\cmd.exe"],
    ["pwsh and Git Bash: Git Bash wins", win([GIT], ["pwsh", "powershell"]), "git_bash", GIT],
  ])("%s", (_name, where, kind, executable) => {
    expect(chooseShell(where)).toMatchObject({ kind, executable });
    expect(chooseShell(where).note).toBeUndefined();
  });

  test.each<[string, ShellHost, ShellKind | undefined, ShellKind]>([
    ["the argument", win([GIT], ["pwsh"]), "pwsh", "pwsh"],
    ["the environment variable", win([GIT], ["pwsh"], { [SHELL_ENV]: "pwsh" }), undefined, "pwsh"],
    ["the argument over the variable", win([GIT], ["pwsh", "powershell"], { [SHELL_ENV]: "pwsh" }), "powershell", "powershell"],
    ["a variable value not usable on Windows", win([GIT], [], { [SHELL_ENV]: "wsl" }), undefined, "git_bash"],
  ])("an explicit choice wins: %s", (_name, where, choice, kind) => {
    expect(chooseShell(where, choice)).toMatchObject({ kind });
  });

  test("an explicit choice that is not installed falls back and says so", () => {
    const spec = chooseShell(win([], ["powershell"]), "git_bash");
    expect(spec).toMatchObject({ kind: "powershell" });
    expect(spec.note).toBe("AGENT_HARNESS_SHELL=git_bash was asked but Git Bash (`bash -c`) was not found; using powershell");
  });
});

describe("the shell lookup is kept per process", () => {
  const spec = (executable: string): ShellSpec => ({ kind: "git_bash", executable, os: "Windows" });
  const counting = (files: string[]): { host: ShellHost; probes: () => number } => {
    let probes = 0;
    return {
      probes: () => probes,
      host: { platform: "win32", has: () => false, exists: (path) => { probes += 1; return files.includes(path); }, env: { ProgramFiles: "C:\\P" } },
    };
  };
  const BASH = "C:\\P\\Git\\bin\\bash.exe";

  test("the second call reuses the found shell and only checks that the file is there", () => {
    resetShellCache();
    const { host, probes } = counting([BASH]);
    expect(cachedShell(undefined, host)).toMatchObject(spec(BASH));
    const after = probes();
    cachedShell(undefined, host);
    expect(probes() - after).toBe(1);
    resetShellCache();
  });

  test("the lookup is redone when the found file is gone", () => {
    resetShellCache();
    const files = [BASH];
    const { host } = counting(files);
    cachedShell(undefined, host);
    files.length = 0;
    expect(cachedShell(undefined, host).kind).toBe("cmd");
    resetShellCache();
  });

  test("the explicit choice is part of the key", () => {
    resetShellCache();
    const { host } = counting([BASH]);
    expect(cachedShell(undefined, host).kind).toBe("git_bash");
    expect(cachedShell("cmd", host).kind).toBe("cmd");
    resetShellCache();
  });
});

describe("shellArgv", () => {
  const spec = (kind: ShellKind, executable: string): ShellSpec => ({ kind, executable, os: "x" });
  test.each<[ShellKind, string, string[]]>([
    ["bash", "bash", ["bash", "-c", "ls"]],
    ["sh", "sh", ["sh", "-c", "ls"]],
    ["cmd", "cmd.exe", ["cmd.exe", "/d", "/s", "/c", "ls"]],
  ])("%s", (kind, executable, argv) => {
    expect(shellArgv(spec(kind, executable), "ls")).toEqual(argv);
  });

  test.each<[ShellKind, string]>([["pwsh", "pwsh"], ["powershell", "powershell.exe"]])("%s runs without a profile or a prompt, and writes UTF-8", (kind, executable) => {
    const argv = shellArgv(spec(kind, executable), "ls");
    expect(argv.slice(0, 4)).toEqual([executable, "-NoProfile", "-NonInteractive", "-Command"]);
    expect(argv[4]?.endsWith("ls")).toBe(true);
    expect(argv[4]).toContain("UTF8Encoding");
  });
});

describe("scrubbedEnvironment", () => {
  test("keeps what a command needs and drops what may hold a credential", () => {
    const kept = scrubbedEnvironment({
      PATH: "/bin", HOME: "/h", LANG: "C",
      AWS_ACCESS_KEY_ID: "a", AWS_REGION: "r", GITHUB_TOKEN: "t", NPM_TOKEN: "n", MY_API_KEY: "k", DB_SECRET: "s", AGENT_HARNESS_MASTER_KEY: "m", ANTHROPIC_API_KEY: "x", Github_Token: "t", DB_PASSWORD: "p",
    });
    expect(Object.keys(kept).sort()).toEqual(["HOME", "LANG", "PATH"]);
  });
});

describe("OutputCap", () => {
  test("keeps everything under the cap", () => {
    const cap = new OutputCap(100);
    cap.push(Buffer.from("hello "));
    cap.push(Buffer.from("world"));
    expect(cap.result()).toEqual({ text: "hello world", cut: 0 });
  });

  test("keeps the head and the tail over the cap, and says how much is between", () => {
    const cap = new OutputCap(20);
    for (let i = 0; i < 10; i += 1) {
      cap.push(Buffer.from(`${i}`.repeat(10)));
    }
    const { text, cut } = cap.result();
    expect(cut).toBe(80);
    expect(text.startsWith("0000000000")).toBe(true);
    expect(text.endsWith("9999999999")).toBe(true);
    expect(text).toContain("[80 bytes cut]");
  });

  const spillDir = mkdtempSync(join(tmpdir(), "ah-spill-"));
  afterAll(() => rmSync(spillDir, { recursive: true, force: true }));
  test.each<[string, number, number | undefined, { cut: number; file: string | null; marker: string | null }]>([
    ["under the cap", 2, undefined, { cut: 0, file: null, marker: null }],
    ["over the cap", 10, undefined, { cut: 80, file: "all", marker: "[80 bytes cut; full output in " }],
    ["past the spill cap", 10, 35, { cut: 80, file: "first", marker: "the file is incomplete, it holds the first 35 bytes only" }],
  ])("a spill file: %s", (name, chunks, maxBytes, want) => {
    const path = join(spillDir, `${name.replaceAll(" ", "-")}/out.txt`);
    const cap = new OutputCap(20, { path, ...(maxBytes === undefined ? {} : { maxBytes }) });
    const all = Array.from({ length: chunks }, (_, i) => `${i}`.repeat(10)).join("");
    for (let i = 0; i < chunks; i += 1) {
      cap.push(Buffer.from(`${i}`.repeat(10)));
    }
    cap.close();
    const result = cap.result();
    expect(result.cut).toBe(want.cut);
    expect(existsSync(path)).toBe(want.file !== null);
    if (want.file !== null) {
      expect(readFileSync(path, "utf8")).toBe(want.file === "all" ? all : all.slice(0, maxBytes));
      expect(result.spillPath).toBe(path);
    }
    if (want.marker === null) {
      expect(result.text).not.toContain("bytes cut");
    } else {
      expect(result.text).toContain(want.marker);
      expect(result.text).toContain(path);
    }
  });
});

const shell = chooseShell();
const dirs: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ah-shell-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});
const run = (command: string, more: { timeoutMs?: number; signal?: AbortSignal; cwd?: string; spill?: { path: string } } = {}) =>
  runShell({ shell, command, cwd: more.cwd ?? folder(), timeoutMs: more.timeoutMs ?? 30_000, maxBytes: 10_000, ...(more.signal === undefined ? {} : { signal: more.signal }), ...(more.spill === undefined ? {} : { spill: more.spill }) });
const bun = (script: string): string => {
  const file = join(folder(), "s.js");
  writeFileSync(file, script);
  const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`;
  return shell.kind === "pwsh" || shell.kind === "powershell" ? `& ${quoted(process.execPath)} ${quoted(file)}` : `"${process.execPath}" "${file}"`;
};
const gone = async (pid: number): Promise<boolean> => {
  for (let i = 0; i < 40; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await Bun.sleep(100);
  }
  return false;
};

describe("runShell on this machine", () => {
  test("runs a command in the folder and returns its output and exit code", async () => {
    const cwd = folder();
    const out = await run("echo hello", { cwd });
    expect(out).toMatchObject({ exitCode: 0, timedOut: false, aborted: false });
    expect(out.output.trim()).toBe("hello");
    const where = await run(bun("console.log(process.cwd())"), { cwd });
    expect(where.output.trim().toLowerCase()).toBe(cwd.toLowerCase());
  }, 30_000);

  test("returns a failing exit code without throwing", async () => {
    expect((await run("exit 3")).exitCode).toBe(3);
  });

  test("a redirect writes text a UTF-8 reader sees, not UTF-16", async () => {
    const cwd = folder();
    expect((await run("echo zqf > out.txt", { cwd })).exitCode).toBe(0);
    expect(readFileSync(join(cwd, "out.txt"), "utf8").replace(/^\uFEFF/, "").trim()).toBe("zqf");
  }, 30_000);

  test("closes stdin: a command that reads it ends at once", async () => {
    const out = await run(bun("const t = await Bun.stdin.text(); console.log('read:' + t.length)"));
    expect(out.output.trim()).toBe("read:0");
  });

  test("hands the command no secret", async () => {
    process.env["AWS_SECRET_ACCESS_KEY"] = "leak-me";
    try {
      const out = await run(bun("console.log('[' + (process.env.AWS_SECRET_ACCESS_KEY ?? '') + '][' + (process.env.PATH ? 'path' : '') + ']')"));
      expect(out.output.trim()).toBe("[][path]");
    } finally {
      delete process.env["AWS_SECRET_ACCESS_KEY"];
    }
  });

  test("cuts long output in the middle", async () => {
    const out = await run(bun("console.log('a'.repeat(30000))"));
    expect(out.cutBytes).toBeGreaterThan(10_000);
    expect(out.output).toContain("bytes cut");
  });

  test.each<["timeout" | "abort"]>([["timeout"], ["abort"]])("a spill file is kept when the call ends by %s", async (how) => {
    const path = join(folder(), "spill.txt");
    const controller = new AbortController();
    const pending = run(bun("process.stdout.write('x'.repeat(50000)); setInterval(() => {}, 1000)"), {
      spill: { path },
      ...(how === "timeout" ? { timeoutMs: 1500 } : { signal: controller.signal }),
    });
    if (how === "abort") {
      setTimeout(() => controller.abort(), 1500);
    }
    const out = await pending;
    expect(out).toMatchObject({ timedOut: how === "timeout", aborted: how === "abort", spillPath: path });
    expect(readFileSync(path, "utf8")).toBe("x".repeat(50000));
  });

  test("a timeout kills the command and the process it started, and says so", async () => {
    const marker = join(folder(), "pid.txt").replaceAll("\\", "/");
    const grandchild = `setTimeout(() => {}, 60000)`;
    const script = `const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(g.pid)); setTimeout(() => {}, 60000);`;
    const out = await run(bun(script), { timeoutMs: 5000 });
    expect(out).toMatchObject({ timedOut: true, exitCode: null });
    expect(out.milliseconds).toBeLessThan(15_000);
    const pid = Number(readFileSync(marker, "utf8"));
    expect(await gone(pid)).toBe(true);
  }, 30_000);

  test.skipIf(process.platform !== "win32" || (shell.kind !== "powershell" && shell.kind !== "pwsh"))("a Start-Process job does not hold the call, outlives the shell, and dies with a killed parent", async () => {
    const job = join(folder(), "job.js");
    writeFileSync(job, "setTimeout(() => {}, 20000)");
    const log = join(folder(), "job.log");
    const q = (text: string): string => `'${text.replaceAll("'", "''")}'`;
    const start = (pidFile: string): string =>
      `$p = Start-Process -WindowStyle Hidden -PassThru -FilePath cmd.exe -ArgumentList ${q(`/c ""${process.execPath}" "${job}" > "${log}" 2>&1"`)}; Set-Content ${q(pidFile)} $p.Id`;
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const pids: number[] = [];
    try {
      const first = join(folder(), "pid1.txt");
      const out = await run(start(first));
      pids.push(Number(readFileSync(first, "utf8")));
      expect(out.exitCode).toBe(0);
      expect(out.milliseconds).toBeLessThan(10_000);
      expect(alive(pids[0] as number)).toBe(true);
      const second = join(folder(), "pid2.txt");
      const killed = await run(`${start(second)}; Start-Sleep -Seconds 30`, { timeoutMs: 4000 });
      pids.push(Number(readFileSync(second, "utf8")));
      expect(killed.timedOut).toBe(true);
      expect(await gone(pids[1] as number)).toBe(true);
    } finally {
      for (const pid of pids) {
        killTree(pid);
      }
    }
  }, 60_000);

  test("an abort kills the command and says so", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 500);
    const out = await run(bun("setTimeout(() => {}, 60000)"), { signal: abort.signal });
    expect(out).toMatchObject({ aborted: true, timedOut: false, exitCode: null });
  }, 30_000);

  test("a folder that is not there is a rejection, not a result", async () => {
    await expect(run("echo hi", { cwd: join(folder(), "missing") })).rejects.toThrow();
    expect(existsSync(folder())).toBe(true);
  });
});
