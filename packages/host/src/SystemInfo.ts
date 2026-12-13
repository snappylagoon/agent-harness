import { arch, platform, release, version } from "node:os";

/**
 * What the host knows about the machine it runs on, for the environment note. This is the host's helper: the bash tool
 * may later share `shellName`. It never spawns a process (no version probing); it reads `node:os` and `Intl` only.
 */
export type SystemInfo = {
  readonly platform: string;
  readonly arch: string;
  readonly osVersion: string;
  readonly shell: string;
  readonly timeZone: string;
};

/** The shell's short name: the basename of `SHELL` when set (Git Bash gives `/usr/bin/bash`), else by platform. */
export function shellName(env: Readonly<Record<string, string | undefined>>, platformName: string): string {
  const shell = env.SHELL;
  if (shell !== undefined && shell !== "") {
    return shell.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") || "sh";
  }
  if (platformName === "win32") {
    return env.PSModulePath !== undefined && env.PSModulePath !== "" ? "powershell" : "cmd";
  }
  return "sh";
}

/** The system info of this machine now. */
export function readSystemInfo(): SystemInfo {
  const name = platform();
  return {
    platform: name,
    arch: arch(),
    osVersion: name === "win32" ? `${version()} ${release()}` : `${version()} ${release()}`.trim(),
    shell: shellName(process.env, name),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
