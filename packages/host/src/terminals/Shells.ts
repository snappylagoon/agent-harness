import { processWindowsEnvironment } from "@agent-harness/agent";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { AiErrorCode, TerminalShellKind } from "@agent-harness/core";

import { TerminalError } from "./Errors";


export type DetectedShell = {
  readonly id: string;
  readonly kind: TerminalShellKind;
  readonly label: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly distro?: string;
  readonly interruptKillsChildren: boolean;
};

export type ShellProbe = {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly which: (program: string) => string | null;
  readonly exists: (path: string) => boolean;
  readonly wslDistros: () => readonly string[];
};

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
      }
    }
    wslCache = list;
    return list;
  })();
  return wslLoading;
}

export function processShellProbe(): ShellProbe {
  return {
    platform: process.platform,
    env: processWindowsEnvironment(),
    which: (program) => Bun.which(program),
    exists: (path) => existsSync(path),
    wslDistros: () => wslCache ?? [],
  };
}

const WIN = (path: string): string => path.replaceAll("/", "\\");

export function isGitBash(path: string): boolean {
  const lower = path.replaceAll("/", "\\").toLowerCase();
  return !lower.includes("\\windows\\system32\\") && !lower.includes("\\windowsapps\\") && !lower.includes("\\msys") && basename(lower) === "bash.exe";
}

function gitBash(probe: ShellProbe): string | null {
  const roots = [probe.env["ProgramFiles"], probe.env["ProgramW6432"], probe.env["ProgramFiles(x86)"], probe.env["LOCALAPPDATA"] === undefined ? undefined : join(probe.env["LOCALAPPDATA"], "Programs")]
    .filter((root): root is string => root !== undefined && root !== "")
    .map((root) => join(root, "Git"));
  const git = probe.which("git");
  if (git !== null) {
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

export function detectShells(probe: ShellProbe = processShellProbe()): DetectedShell[] {
  return probe.platform === "win32" ? windowsShells(probe) : posixShells(probe);
}

export function pickShell(shells: readonly DetectedShell[], id?: string): DetectedShell {
  const bashes = shells.filter((candidate) => candidate.kind === TerminalShellKind.GitBash || candidate.kind === TerminalShellKind.Bash);
  const shell = id === undefined ? shells[0] : (shells.find((candidate) => candidate.id === id) ?? (id === "bash" && bashes.length === 1 ? bashes[0] : undefined));
  if (shell === undefined) {
    throw new TerminalError(AiErrorCode.TerminalShellNotFound, id === undefined ? "no shell was found on this machine" : `no shell ${id}; the shells here are: ${shells.map((candidate) => candidate.id).join(", ")}. Leave the shell argument out to use the default (${shells[0]?.id ?? "none"})`, { shell: id ?? null });
  }
  return shell;
}

export function wslPath(path: string): string {
  const drive = /^([A-Za-z]):[\\/]*(.*)$/.exec(path);
  if (drive === null) {
    return path.replaceAll("\\", "/");
  }
  const rest = (drive[2] ?? "").replaceAll("\\", "/");
  return `/mnt/${(drive[1] as string).toLowerCase()}${rest === "" ? "" : `/${rest}`}`;
}

export function shellLaunch(shell: DetectedShell, cwd: string): { readonly file: string; readonly args: readonly string[] } {
  if (shell.kind === TerminalShellKind.Wsl && shell.distro !== undefined) {
    return { file: shell.executable, args: ["-d", shell.distro, "--cd", wslPath(cwd)] };
  }
  return { file: shell.executable, args: shell.args };
}

export type ShellIntegration = {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

const POWERSHELL_SNIPPET =
  "$global:__ahPrompt = $function:prompt; " +
  "function global:prompt { $ok = $?; $code = $global:LASTEXITCODE; $esc = [char]27; $bel = [char]7; $exit = if ($ok) { 0 } elseif ($code) { $code } else { 1 }; " +
  "\"$esc]633;D;$exit$bel$esc]633;A$bel\" + (& $global:__ahPrompt) }";

const BASH_PROMPT_COMMAND = String.raw`printf '\033]633;D;%s\007\033]633;A\007' "$?"`;
const BASH_PS0 = String.raw`\e]633;C\a`;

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
