import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { launchable } from "@agent-harness/agent";
import { HarnessId } from "@agent-harness/core";
import { descriptorOf } from "../availability/Descriptors";
import { resolveExecutable } from "../availability/Executable";

/** Non-secret local installation references. Credentials remain owned by the selected Antigravity/Gemini home. */
export type AntigravityRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };
export const ANTIGRAVITY_RUNTIME_BUILD_ENV = "AGENT_HARNESS_ANTIGRAVITY_RUNTIME";
const REFERENCE_ENV = [
  "PATH",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "GEMINI_DIR",
  "ANTIGRAVITY_CLI_DIR",
] as const;
declare const __ANTIGRAVITY_RUNTIME__: AntigravityRuntime | null | undefined;

/** Capture paths, not tokens or API keys, before the managed build clears its environment. */
export function captureAntigravityRuntime(source: Readonly<Record<string, string | undefined>> = process.env): AntigravityRuntime {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    const key = REFERENCE_ENV.find((allowed) => allowed.toLowerCase() === name.toLowerCase());
    if (key !== undefined && value !== undefined) env[key] = value;
  }
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  env.USERPROFILE ??= home;
  env.HOME ??= home;
  const geminiBin = join(home, ".gemini", "bin");
  const defaultPath = process.platform === "win32"
    ? [geminiBin, join(home, "AppData/Roaming/npm"), "C:/Program Files/nodejs", "C:/Windows/system32"].join(delimiter)
    : [geminiBin, "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter);
  env.PATH = env.PATH ? [geminiBin, env.PATH].join(delimiter) : defaultPath;
  const executable = resolveExecutable(descriptorOf(HarnessId.Antigravity), env.PATH);
  if (executable === null) return { command: null, env };
  const launch = launchable(executable, []);
  return { command: [launch.command, ...launch.args], env };
}

export function antigravityRuntime(): AntigravityRuntime {
  return typeof __ANTIGRAVITY_RUNTIME__ !== "undefined" && __ANTIGRAVITY_RUNTIME__ !== null ? __ANTIGRAVITY_RUNTIME__ : captureAntigravityRuntime();
}

export function antigravityBuildRuntime(source: Readonly<Record<string, string | undefined>> = process.env): AntigravityRuntime {
  const raw = source[ANTIGRAVITY_RUNTIME_BUILD_ENV];
  if (raw === undefined) return captureAntigravityRuntime(source);
  const value = JSON.parse(raw) as AntigravityRuntime;
  if (
    typeof value !== "object" ||
    value === null ||
    typeof value.env !== "object" ||
    value.env === null ||
    Array.isArray(value.env) ||
    !Object.entries(value.env).every(([key, text]) => (REFERENCE_ENV as readonly string[]).includes(key) && typeof text === "string") ||
    !(value.command === null || (Array.isArray(value.command) && value.command.length > 0 && value.command.every((part) => typeof part === "string" && !/[\r\n\0]/.test(part))))
  ) {
    throw new Error("Invalid Antigravity runtime references");
  }
  return { command: value.command, env: value.env };
}

export const antigravityBuildEnvironment = (source: Readonly<Record<string, string | undefined>>): Record<string, string> => ({
  [ANTIGRAVITY_RUNTIME_BUILD_ENV]: JSON.stringify(antigravityBuildRuntime(source)),
});
