import { processWindowsEnvironment } from "@agent-harness/agent";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { AiErrorCode, TerminalShellKind } from "@agent-harness/core";

import { TerminalError } from "./Errors";

/**
 * The shells a terminal can run (`terminals.shells`), found in the engine (docs/specs/DOCK_WORKSPACE_PLAN.md, 8). `detectShells` takes a probe of
 * the machine, so Windows and POSIX are both tested on any machine as pure tables. The first shell is the default: PowerShell 7, else Windows
 * PowerShell on Windows; `$SHELL` (else bash) elsewhere. A terminal runs its shell interactive (no `-NonInteractive`).
 */

export type DetectedShell = {
  /** What `terminals.create` `shell` names: `pwsh`, `git_bash`, `wsl:Ubuntu`, `bash`. */
  readonly id: string;
  readonly kind: TerminalShellKind;
  readonly label: string;
  readonly executable: string;
  readonly args: readonly string[];
  /** A WSL distro: the launch adds `-d <name> --cd <path>`. */
  readonly distro?: string;
  /** The shell ignores `\x03` on ConPTY while a command runs: an interrupt kills its children (PtyDriver `interruptKillsChildren`). */
  readonly interruptKillsChildren: boolean;
};

/** What `detectShells` asks of the machine. */
export type ShellProbe = {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The full path of a program on the PATH, or null. */
  readonly which: (program: string) => string | null;
  readonly exists: (path: string) => boolean;
  /** The installed WSL distributions (names). */
  readonly wslDistros: () => readonly string[];
};

/** The names `wsl.exe -l -q` prints (UTF-16LE with a byte order mark; blank lines and a NUL are noise). */
export function parseWslList(output: Uint8Array | string): string[] {
  const text = typeof output === "string" ? output : new TextDecoder("utf-16le").decode(output);
  return text
    .replaceAll("\u0000", "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

let wslCache: readonly string[] | null = null;
let wslLoading: Promise<readonly string[]> | null = null;

/** Reads the WSL distro list once (`wsl.exe -l -q`, async, hidden window, 5 s limit) and keeps it. Never rejects; empty off Windows or when WSL fails. */
export function loadWslDistros(): Promise<readonly string[]> {
  if (wslCache !== null) return Promise.resolve(wslCache);
  wslLoading ??= (async (): Promise<readonly string[]> => {
    let list: readonly string[] = [];
    if (process.platform === "win32") {
      try {
        const proc = Bun.spawn(["wsl.exe", "-l", "-q"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
        const timer = setTimeout(() => proc.kill(), 5000);
        try {
          const [bytes, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited]);
          if (code === 0) list = parseWslList(new Uint8Array(bytes));
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // no wsl.exe: no distros
      }
    }
    wslCache = list;
    return list;
  })();
  return wslLoading;
}

/** The machine this process runs on. */
export function processShellProbe(): ShellProbe {
  return {
    platform: process.platform,
    env: processWindowsEnvironment(),
    which: (program) => Bun.which(program),
    exists: (path) => existsSync(path),
    // the answer of `loadWslDistros` (called before the probe is used); empty until it has run
    wslDistros: () => wslCache ?? [],
  };
}

const WIN = (path: string): string => path.replaceAll("/", "\\");

/** Whether a `bash.exe` is the WSL launcher in System32 or MSYS2's, neither of which is Git Bash. */
export function isGitBash(path: string): boolean {
  const lower = path.replaceAll("/", "\\").toLowerCase();
  return !lower.includes("\\windows\\system32\\") && !lower.includes("\\windowsapps\\") && !lower.includes("\\msys") && basename(lower) === "bash.exe";
}

/** Git Bash from the Git for Windows install: the known folders, then the folder `git` is on the PATH in. Never a `bash` found on the PATH. */
function gitBash(probe: ShellProbe): string | null {
  const roots = [probe.env["ProgramFiles"], probe.env["ProgramW6432"], probe.env["ProgramFiles(x86)"], probe.env["LOCALAPPDATA"] === undefined ? undefined : join(probe.env["LOCALAPPDATA"], "Programs")]
    .filter((root): root is string => root !== undefined && root !== "")
    .map((root) => join(root, "Git"));
  const git = probe.which("git");
  if (git !== null) {
    // <Git>\cmd\git.exe or <Git>\bin\git.exe, not <Git>\mingw64\bin\git.exe
    const folder = dirname(dirname(WIN(git)));
    roots.push(basename(folder).toLowerCase().startsWith("mingw") ? dirname(folder) : folder);
  }
  for (const root of roots) {
    const candidate = WIN(join(root, "bin", "bash.exe"));
    if (isGitBash(candidate) && probe.exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function windowsShells(probe: ShellProbe): DetectedShell[] {
  const found: DetectedShell[] = [];
  const system32 = join(probe.env["SystemRoot"] ?? "C:\\Windows", "System32");
  const pwsh = probe.which("pwsh") ?? [probe.env["ProgramFiles"], probe.env["ProgramW6432"]].filter((root): root is string => !!root).map((root) => WIN(join(root, "PowerShell", "7", "pwsh.exe"))).find((path) => probe.exists(path)) ?? null;
  if (pwsh !== null) {
    found.push({ id: "pwsh", kind: TerminalShellKind.Pwsh, label: "PowerShell 7", executable: pwsh, args: ["-NoLogo"], interruptKillsChildren: true });
  }
  const powershell = probe.which("powershell") ?? WIN(join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"));
  if (probe.which("powershell") !== null || probe.exists(powershell)) {
    found.push({ id: "powershell", kind: TerminalShellKind.Powershell, label: "Windows PowerShell", executable: powershell, args: ["-NoLogo"], interruptKillsChildren: true });
  }
  const bash = gitBash(probe);
  if (bash !== null) {
    found.push({ id: "git_bash", kind: TerminalShellKind.GitBash, label: "Git Bash", executable: bash, args: ["--login", "-i"], interruptKillsChildren: false });
  }
  const cmd = probe.env["ComSpec"] ?? WIN(join(system32, "cmd.exe"));
  found.push({ id: "cmd", kind: TerminalShellKind.Cmd, label: "Command Prompt", executable: cmd, args: [], interruptKillsChildren: true });
  const wsl = probe.which("wsl") ?? (probe.exists(WIN(join(system32, "wsl.exe"))) ? WIN(join(system32, "wsl.exe")) : null);
  if (wsl !== null) {
    for (const distro of probe.wslDistros()) {
      found.push({ id: `wsl:${distro}`, kind: TerminalShellKind.Wsl, label: `WSL: ${distro}`, executable: wsl, args: [], distro, interruptKillsChildren: false });
    }
  }
  return found;
}

const POSIX_KINDS: Readonly<Record<string, TerminalShellKind>> = { bash: TerminalShellKind.Bash, zsh: TerminalShellKind.Zsh, fish: TerminalShellKind.Fish, sh: TerminalShellKind.Sh };

function posixShells(probe: ShellProbe): DetectedShell[] {
  const found: DetectedShell[] = [];
  const add = (executable: string): void => {
    const name = basename(executable);
    const kind = POSIX_KINDS[name];
    if (kind !== undefined && !found.some((shell) => shell.id === name)) {
      found.push({ id: name, kind, label: name, executable, args: ["-i"], interruptKillsChildren: false });
    }
  };
  const login = probe.env["SHELL"];
  if (login !== undefined && login !== "" && probe.exists(login)) {
    add(login);
  }
  for (const name of ["bash", "zsh", "fish", "sh"]) {
    const path = probe.which(name);
    if (path !== null) {
      add(path);
    }
  }
  return found;
}

/** The shells of the machine, the default first. */
export function detectShells(probe: ShellProbe = processShellProbe()): DetectedShell[] {
  return probe.platform === "win32" ? windowsShells(probe) : posixShells(probe);
}

/** The shell `id` names, or the default (the first) when none is named; `terminal_shell_not_found` when it is not among `shells`. A plain `bash` is Git Bash when that is the one bash here. */
export function pickShell(shells: readonly DetectedShell[], id?: string): DetectedShell {
  const bashes = shells.filter((candidate) => candidate.kind === TerminalShellKind.GitBash || candidate.kind === TerminalShellKind.Bash);
  const shell = id === undefined ? shells[0] : (shells.find((candidate) => candidate.id === id) ?? (id === "bash" && bashes.length === 1 ? bashes[0] : undefined));
  if (shell === undefined) {
    throw new TerminalError(AiErrorCode.TerminalShellNotFound, id === undefined ? "no shell was found on this machine" : `no shell ${id}; the shells here are: ${shells.map((candidate) => candidate.id).join(", ")}. Leave the shell argument out to use the default (${shells[0]?.id ?? "none"})`, { shell: id ?? null });
  }
  return shell;
}

/** A Windows path as WSL sees it: `C:\a\b` is `/mnt/c/a/b`; a UNC path or one already POSIX is left as it is. */
export function wslPath(path: string): string {
  const drive = /^([A-Za-z]):[\\/]*(.*)$/.exec(path);
  if (drive === null) {
    return path.replaceAll("\\", "/");
  }
  const rest = (drive[2] ?? "").replaceAll("\\", "/");
  return `/mnt/${(drive[1] as string).toLowerCase()}${rest === "" ? "" : `/${rest}`}`;
}

/** The program and arguments that start `shell` in `cwd` (the process cwd is `cwd` too; WSL gets the translated path through `--cd`). */
export function shellLaunch(shell: DetectedShell, cwd: string): { readonly file: string; readonly args: readonly string[] } {
  if (shell.kind === TerminalShellKind.Wsl && shell.distro !== undefined) {
    return { file: shell.executable, args: ["-d", shell.distro, "--cd", wslPath(cwd)] };
  }
  return { file: shell.executable, args: shell.args };
}

/** What a shell needs to emit OSC 633 marks (`Marks.ts`): extra launch arguments and environment. */
export type ShellIntegration = {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

// PowerShell: wrap `prompt` so each prompt reports the last command's exit code (D) and starts a prompt (A). There is no cheap pre-execution hook,
// so a PowerShell command's output start is the end of what was typed (`Registry.runCommand`).
const POWERSHELL_SNIPPET =
  "$global:__ahPrompt = $function:prompt; " +
  "function global:prompt { $ok = $?; $code = $global:LASTEXITCODE; $esc = [char]27; $bel = [char]7; $exit = if ($ok) { 0 } elseif ($code) { $code } else { 1 }; " +
  "\"$esc]633;D;$exit$bel$esc]633;A$bel\" + (& $global:__ahPrompt) }";

// bash: PROMPT_COMMAND reports D and A before each prompt; PS0 (bash 4.4+) prints C when a command is about to run.
const BASH_PROMPT_COMMAND = String.raw`printf '\033]633;D;%s\007\033]633;A\007' "$?"`;
const BASH_PS0 = String.raw`\e]633;C\a`;

/**
 * The opt-in launch changes that make `shell` emit marks, or null when it cannot cheaply and safely (cmd, fish, sh, WSL, zsh: no hook can be set
 * from the launch alone; a command line there is run without marks). A user's rc file that replaces `PROMPT_COMMAND` or `prompt` turns the
 * marks off again, which `terminal_run` notices (no mark arrives) and answers `marks: false`.
 */
export function shellIntegration(shell: DetectedShell): ShellIntegration | null {
  switch (shell.kind) {
    case TerminalShellKind.Pwsh:
    case TerminalShellKind.Powershell:
      return { args: ["-NoExit", "-EncodedCommand", Buffer.from(POWERSHELL_SNIPPET, "utf16le").toString("base64")], env: {} };
    case TerminalShellKind.Bash:
    case TerminalShellKind.GitBash:
      return { args: [], env: { PROMPT_COMMAND: BASH_PROMPT_COMMAND, PS0: BASH_PS0 } };
    default:
      return null;
  }
}
