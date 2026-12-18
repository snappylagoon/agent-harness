import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { launchable } from "@agent-harness/agent";
import { HarnessId } from "@agent-harness/core/Harnesses";
import { descriptorOf } from "../availability/Descriptors";
import { resolveExecutable } from "../availability/Executable";

/** Non-secret local installation references. Credentials remain owned by the selected Codex home. */
export type CodexRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };
export const CODEX_RUNTIME_BUILD_ENV = "AGENT_HARNESS_CODEX_RUNTIME";
const REFERENCE_ENV = ["PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "LANG", "CODEX_HOME"] as const;
declare const __CODEX_RUNTIME__: CodexRuntime | null | undefined;

/** Capture paths, not tokens or API keys, before the managed build clears its environment. */
export function captureCodexRuntime(source: Readonly<Record<string, string | undefined>> = process.env): CodexRuntime {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const key = REFERENCE_ENV.find((allowed) => allowed.toLowerCase() === name.toLowerCase());
    if (key !== undefined && value !== undefined) env[key] = value;
  }
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  env.CODEX_HOME ??= join(home, ".codex");
  env.USERPROFILE ??= home;
  env.HOME ??= home;
  env.PATH ??= process.platform === "win32" ? [join(home, "AppData/Roaming/npm"), "C:/Program Files/nodejs", "C:/Windows/system32"].join(delimiter) : "/usr/local/bin:/usr/bin:/bin";
  const executable = resolveExecutable(descriptorOf(HarnessId.Codex), env.PATH);
  if (executable === null) return { command: null, env };
  const launch = launchable(executable, []);
  return { command: [launch.command, ...launch.args], env };
}

export function codexRuntime(): CodexRuntime {
  return typeof __CODEX_RUNTIME__ !== "undefined" && __CODEX_RUNTIME__ !== null ? __CODEX_RUNTIME__ : captureCodexRuntime();
}

export function codexBuildRuntime(source: Readonly<Record<string, string | undefined>> = process.env): CodexRuntime {
  const raw = source[CODEX_RUNTIME_BUILD_ENV];
  if (raw === undefined) return captureCodexRuntime(source);
  const value = JSON.parse(raw) as CodexRuntime;
  if (typeof value !== "object" || value === null || typeof value.env !== "object" || value.env === null || Array.isArray(value.env)
    || !Object.entries(value.env).every(([key, text]) => (REFERENCE_ENV as readonly string[]).includes(key) && typeof text === "string")
    || !(value.command === null || (Array.isArray(value.command) && value.command.length > 0 && value.command.every((part) => typeof part === "string" && !/[\r\n\0]/.test(part))))) {
    throw new Error("Invalid Codex runtime references");
  }
  return { command: value.command, env: value.env };
}

export const codexBuildEnvironment = (source: Readonly<Record<string, string | undefined>>): Record<string, string> => ({ [CODEX_RUNTIME_BUILD_ENV]: JSON.stringify(codexBuildRuntime(source)) });
