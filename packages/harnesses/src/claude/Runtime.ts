import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { RUNTIME, cliEnvironment, launchable, processWindowsEnvironment } from "@agent-harness/agent";
import { HarnessId } from "@agent-harness/core/Harnesses";
import { descriptorOf } from "../availability/Descriptors";
import { resolveExecutable } from "../availability/Executable";

export type ClaudeCliRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };

const NAMES = [...RUNTIME, "CLAUDE_CONFIG_DIR", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"];

/**
 * Where `claude` is on this machine, and the environment to run it with. Read at run time: the desktop engine starts
 * without a PATH, so on Windows it is rebuilt from the registry, then the installers' own folders are searched too.
 */
export function claudeCliRuntime(source: Readonly<Record<string, string | undefined>> = processWindowsEnvironment(), platform: NodeJS.Platform = process.platform): ClaudeCliRuntime {
  const windows = platform === "win32";
  const given = windows ? Object.fromEntries(Object.entries(source).map(([key, value]) => [key.toUpperCase(), value])) : source;
  const env = cliEnvironment(null, { names: NAMES, source: given });
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  env.HOME ??= home;
  if (windows) env.USERPROFILE ??= home;
  const known = windows
    ? [join(home, ".local", "bin"), join(env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"), join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Microsoft", "WinGet", "Links")]
    : [join(home, ".local", "bin"), "/usr/local/bin", "/opt/homebrew/bin"];
  env.PATH = [...(env.PATH ?? "").split(delimiter), ...known].filter(Boolean).join(delimiter);
  const executable = resolveExecutable(descriptorOf(HarnessId.ClaudeCode), env.PATH);
  if (executable === null) return { command: null, env };
  try {
    const launch = launchable(executable, []);
    return { command: [launch.command, ...launch.args], env };
  } catch {
    return { command: [executable], env };
  }
}
