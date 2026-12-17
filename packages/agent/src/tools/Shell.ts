import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

import { SECRET_ENV_NAMES } from "./ShellRules";
import { envValue, processWindowsEnvironment, windowsSystemRoot } from "./WindowsEnvironment";

/**
 * The platform's shell, and one command run in it: the helper the `bash` tool (`Bash.ts`) is built on.
 *
 * **Which shell.** Linux and macOS: `bash -c`, else `sh -c`. Windows: PowerShell, `pwsh` when it is on the PATH, else `powershell.exe`
 * (`-NoProfile -NonInteractive -Command`), else `cmd.exe /d /s /c`. `chooseShell` takes the platform and a probe for what is installed, so
 * every platform is tested on any machine (`git_bash` and `wsl` are kinds the terminals list, `terminals/Shells.ts` in the host; `chooseShell` never picks them); `describeShell` is what the model is told (the real shell and the OS, so it writes the right dialect).
 *
 * **One command.** `runShell` runs it with the folder as its cwd, stdin closed, an environment without secrets (`scrubbedEnvironment`), a
 * hard timeout and an abort signal, both of which kill the whole process tree (a process group on Unix, `taskkill /T /F` on Windows: only the
 * pid this call started and what it started), and the output (both streams, in the order they arrive) kept to a size cap: the head and the
 * tail, with a marker for the cut.
 */

export type ShellKind = "bash" | "sh" | "pwsh" | "powershell" | "cmd" | "git_bash" | "wsl";

export type ShellSpec = {
  readonly kind: ShellKind;
  readonly executable: string;
  /** The operating system's name as the model is told it. */
  readonly os: string;
};

/** What `chooseShell` asks of the machine: the platform and whether a program is on the PATH. */
export type ShellHost = {
  readonly platform: NodeJS.Platform;
  readonly has: (program: string) => boolean;
  /** Windows only: the OS folder. With it the built-in shells are named by their full path under it, so a process with no PATH still starts them. */
  readonly systemRoot?: string;
  readonly exists?: (path: string) => boolean;
};

const OS_NAMES: Readonly<Record<string, string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/** The host this process runs on. */
export function processShellHost(): ShellHost {
  if (process.platform !== "win32") {
    return { platform: process.platform, has: (program) => Bun.which(program) !== null };
  }
  // the engine may have been started with no PATH at all (the managed desktop): look in the completed environment, and name the OS shells by path
  const path = envValue(processWindowsEnvironment(), "Path");
  return { platform: "win32", has: (program) => Bun.which(program, path === undefined ? {} : { PATH: path }) !== null, systemRoot: windowsSystemRoot(), exists: existsSync };
}

/** The shell for `host`, by the order above. */
export function chooseShell(host: ShellHost = processShellHost()): ShellSpec {
  const os = OS_NAMES[host.platform] ?? host.platform;
  if (host.platform === "win32") {
    if (host.has("pwsh")) {
      return { kind: "pwsh", executable: "pwsh", os };
    }
    if (host.has("powershell")) {
      return { kind: "powershell", executable: "powershell.exe", os };
    }
    if (host.systemRoot === undefined) {
      return { kind: "cmd", executable: "cmd.exe", os };
    }
    // Windows ships both under its own folder: no PATH and no install is needed
    const system32 = join(host.systemRoot, "System32");
    const builtIn = join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
    if (host.exists?.(builtIn) === true) {
      return { kind: "powershell", executable: builtIn, os };
    }
    return { kind: "cmd", executable: join(system32, "cmd.exe"), os };
  }
  return host.has("bash") ? { kind: "bash", executable: "bash", os } : { kind: "sh", executable: "sh", os };
}

/** PowerShell writes its output in the console's code page unless told; a console that is not there makes the setting throw, which is not a failure. */
const UTF8_OUTPUT =
  "try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}; " +
  // Windows PowerShell 5 redirects (`>`) and writes files in UTF-16LE or the ANSI page: a file a model writes would not be text to git or a build
  "$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'; $PSDefaultParameterValues['Set-Content:Encoding'] = 'utf8'; $PSDefaultParameterValues['Add-Content:Encoding'] = 'utf8'; ";

/** The program and arguments that run `command` in `shell`. */
export function shellArgv(shell: ShellSpec, command: string): string[] {
  switch (shell.kind) {
    case "bash":
    case "sh":
    case "git_bash":
      return [shell.executable, "-c", command];
    case "wsl":
      return [shell.executable, "--", "bash", "-c", command];
    case "cmd":
      return [shell.executable, "/d", "/s", "/c", command];
    default:
      return [shell.executable, "-NoProfile", "-NonInteractive", "-Command", `${UTF8_OUTPUT}${command}`];
  }
}

const LABELS: Readonly<Record<ShellKind, string>> = {
  bash: "bash (`bash -c`)",
  sh: "sh (`sh -c`)",
  pwsh: "PowerShell 7 (`pwsh`)",
  powershell: "Windows PowerShell 5 (`powershell.exe`)",
  cmd: "cmd.exe",
  git_bash: "Git Bash (`bash -c`)",
  wsl: "WSL (`wsl.exe -- bash -c`)",
};

/** On Windows `Start-Process -RedirectStandardOutput` hands the child this call's own pipes, which holds the call until the job ends (measured), so the redirect goes inside `cmd.exe /c`. */
const POWERSHELL_IDIOM = "Start-Process -WindowStyle Hidden -FilePath cmd.exe -ArgumentList '/c <command> > <log> 2>&1'";
const POSIX_IDIOM = "nohup <command> > <log> 2>&1 &";

/** How a job that must outlive the call's timeout is started detached, per shell, with its output in a file. */
export const DETACHED_IDIOMS: Readonly<Record<ShellKind, string>> = {
  bash: POSIX_IDIOM,
  sh: POSIX_IDIOM,
  pwsh: POWERSHELL_IDIOM,
  powershell: POWERSHELL_IDIOM,
  cmd: "start /b <command> > <log> 2>&1",
  git_bash: POSIX_IDIOM,
  wsl: POSIX_IDIOM,
};

/** The detached-job idiom of `shell`. */
export function detachedIdiom(shell: ShellSpec): string {
  return DETACHED_IDIOMS[shell.kind];
}

/** The shell and the OS in words, as the model is told them. */
export function describeShell(shell: ShellSpec): string {
  return `${LABELS[shell.kind]} on ${shell.os}`;
}

/** `source` without the variables that may hold a credential (`SECRET_ENV_NAMES`). */
export function scrubbedEnvironment(source: Readonly<Record<string, string | undefined>> = processWindowsEnvironment()): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && !SECRET_ENV_NAMES.some((pattern) => pattern.test(name))) {
      kept[name] = value;
    }
  }
  return kept;
}

/** The most a spill file holds: past it nothing more is written and the marker says the file is incomplete. */
export const SPILL_MAX_BYTES = 50 * 1024 * 1024;

/** Where a command's whole output is also written when it is cut, and the most that file may hold (default `SPILL_MAX_BYTES`). */
export type ShellSpill = { readonly path: string; readonly maxBytes?: number };

/**
 * Output kept to `max` bytes: the first and the last half, and a marker that says how much was cut between them.
 * With a `spill` the whole output (both streams, in arrival order) is also written to that file, but only once it is known to be cut: a short output leaves no file.
 */
export class OutputCap {
  private readonly head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private total = 0;
  /** Every chunk, until the output outgrows the cap (then they went to the file). */
  private pending: Buffer[] | null = [];
  private fd: number | null = null;
  private written = 0;
  private incomplete = false;
  private spilled = false;

  constructor(
    private readonly max: number,
    private readonly spill?: ShellSpill,
  ) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    this.spillChunk(chunk);
    const half = Math.floor(this.max / 2);
    let rest = chunk;
    if (this.headBytes < half) {
      const take = rest.subarray(0, half - this.headBytes);
      this.head.push(take);
      this.headBytes += take.length;
      rest = rest.subarray(take.length);
    }
    if (rest.length === 0) {
      return;
    }
    this.tail.push(rest);
    this.tailBytes += rest.length;
    // the tail keeps its last `half` bytes: whole chunks that fall out of it are dropped, and the first kept one is trimmed
    while (this.tailBytes - (this.tail[0]?.length ?? 0) >= half) {
      this.tailBytes -= this.tail.shift()?.length ?? 0;
    }
  }

  private spillChunk(chunk: Buffer): void {
    if (this.spill === undefined) {
      return;
    }
    if (this.pending === null) {
      this.write(chunk);
      return;
    }
    this.pending.push(chunk);
    if (this.total <= 2 * Math.floor(this.max / 2)) {
      return;
    }
    // the output is cut now: open the file and give it what came so far
    const earlier = this.pending;
    this.pending = null;
    try {
      mkdirSync(dirname(this.spill.path), { recursive: true });
      this.fd = openSync(this.spill.path, "w");
      this.spilled = true;
    } catch {
      // no file: the output is cut with no path in the marker
      return;
    }
    for (const one of earlier) {
      this.write(one);
    }
  }

  private write(chunk: Buffer): void {
    if (this.fd === null || this.incomplete) {
      return;
    }
    const room = Math.max(0, (this.spill?.maxBytes ?? SPILL_MAX_BYTES) - this.written);
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
    try {
      writeSync(this.fd, part);
      this.written += part.length;
    } catch {
      this.incomplete = true;
      return;
    }
    if (part.length < chunk.length) {
      this.incomplete = true;
    }
  }

  /** Close the spill file, if one was opened (call before `result()`; the file can be read at once). */
  close(): void {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        // already closed
      }
      this.fd = null;
    }
    this.pending = null;
  }

  /** The text, how many bytes were cut (0: nothing), and the spill file when one holds the output. */
  result(): { readonly text: string; readonly cut: number; readonly spillPath?: string } {
    const half = Math.floor(this.max / 2);
    const all = Buffer.concat(this.tail);
    const tail = all.subarray(Math.max(0, all.length - half));
    const cut = this.total - this.headBytes - tail.length;
    const head = Buffer.concat(this.head).toString("utf8");
    if (cut <= 0) {
      return { text: head + tail.toString("utf8"), cut: 0 };
    }
    const path = this.spilled ? this.spill?.path : undefined;
    const where = path === undefined ? "" : this.incomplete ? `; the file is incomplete, it holds the first ${this.written} bytes only: ${path}` : `; full output in ${path}`;
    const text = `${head}\n... [${cut} bytes cut${where}] ...\n${tail.toString("utf8")}`;
    return path === undefined ? { text, cut } : { text, cut, spillPath: path };
  }
}

/** Kill the process `pid` and everything it started: a process group on Unix (the child leads one), `taskkill /T /F` on Windows. Only that pid's tree. Does not wait for taskkill. */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  try {
    if (platform === "win32") {
      // async and not waited for: a sync taskkill froze the host event loop for as long as the tree took to die
      const killer = spawn(join(windowsSystemRoot(), "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => undefined);
      killer.unref();
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // it is gone already
  }
}

export type ShellRun = {
  readonly shell: ShellSpec;
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string>>;
  /** Also write the whole output to this file when it is cut (`OutputCap`); the marker names it. */
  readonly spill?: ShellSpill;
};

export type ShellResult = {
  /** Null when the shell was killed (a timeout, an abort) or ended on a signal. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly output: string;
  readonly cutBytes: number;
  /** The file that holds the whole output (or its first `SPILL_MAX_BYTES`): set only when the output was cut and the file was written. */
  readonly spillPath?: string;
  readonly milliseconds: number;
};

/** How long a killed command is waited for before its pipes are given up on. */
const GRACE_MS = 2_000;

/** Run one command; rejects only when the shell cannot be started (`ENOENT`, a cwd that is not there). */
export function runShell(run: ShellRun): Promise<ShellResult> {
  const [executable, ...args] = shellArgv(run.shell, run.command);
  const started = Date.now();
  const cap = new OutputCap(run.maxBytes, run.spill);
  return new Promise<ShellResult>((resolve, reject) => {
    if (run.signal?.aborted === true) {
      resolve({ exitCode: null, timedOut: false, aborted: true, output: "", cutBytes: 0, milliseconds: 0 });
      return;
    }
    const child = spawn(executable as string, args, {
      cwd: run.cwd,
      env: run.env ?? scrubbedEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // a process group of its own on Unix, so the whole tree can be killed by the group
      detached: process.platform !== "win32",
    });
    let cause: "exit" | "timeout" | "abort" = "exit";
    let settled = false;
    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      run.signal?.removeEventListener("abort", onAbort);
      cap.close();
      const { text, cut, spillPath } = cap.result();
      resolve({ exitCode, timedOut: cause === "timeout", aborted: cause === "abort", output: text, cutBytes: cut, ...(spillPath === undefined ? {} : { spillPath }), milliseconds: Date.now() - started });
    };
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      if (child.pid !== undefined) {
        killTree(child.pid);
      }
      // a grandchild that kept a pipe open must not hold the call
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(null);
      }, GRACE_MS);
    };
    const timer = setTimeout(() => {
      cause = "timeout";
      stop();
    }, run.timeoutMs);
    const onAbort = (): void => {
      cause = "abort";
      stop();
    };
    run.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => cap.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => cap.push(chunk));
    child.on("error", (error) => {
      if (!settled) {
        settled = true;
        cap.close();
        clearTimeout(timer);
        clearTimeout(grace);
        run.signal?.removeEventListener("abort", onAbort);
        reject(error);
      }
    });
    child.on("close", (code) => finish(cause === "exit" ? code : null));
  });
}
