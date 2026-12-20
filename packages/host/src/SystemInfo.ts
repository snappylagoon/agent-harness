import { arch, platform, release, version } from "node:os";

export type SystemInfo = {
  readonly platform: string;
  readonly arch: string;
  readonly osVersion: string;
  readonly shell: string;
  readonly timeZone: string;
};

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
