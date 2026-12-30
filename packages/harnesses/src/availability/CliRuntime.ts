import { homedir } from "node:os";
import { join } from "node:path";

import { RUNTIME, cliEnvironment, launchable, processWindowsEnvironment } from "@agent-harness/agent/Authoring";
import { HarnessId } from "@agent-harness/core/Harnesses";
import { descriptorOf } from "./Descriptors";
import { resolveExecutable } from "./Executable";

/** Where a vendor CLI is and the environment to run it with. `command` is null when it is not installed. */
export type CliRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };

/** The CLIs this module can find: the harness ids, plus `pi` which has no descriptor row. */
export const CliName = { ...HarnessId, Pi: "pi" } as const;
export type CliName = (typeof CliName)[keyof typeof CliName];

type CliSpec = {
  readonly executable: string;
  readonly windowsNames: readonly string[];
  /** Variables copied besides the runtime ones: where the CLI keeps its own login and profile. Never a key or token. */
  readonly env: readonly string[];
  /** Folders searched after PATH, relative to the home folder. */
  readonly homeDirs: readonly (readonly string[])[];
  /** A variable that names the profile folder, and its default under the home folder. */
  readonly profile?: { readonly name: string; readonly dir: string };
};

const LOGIN_CACHE = ["APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];

const specOf = (name: CliName): CliSpec => {
  switch (name) {
    case CliName.ClaudeCode: return { ...fromDescriptor(HarnessId.ClaudeCode), env: [...LOGIN_CACHE, "CLAUDE_CONFIG_DIR"], homeDirs: [[".local", "bin"]] };
    case CliName.Codex: return { ...fromDescriptor(HarnessId.Codex), env: [...LOGIN_CACHE, "CODEX_HOME"], homeDirs: [[".local", "bin"]], profile: { name: "CODEX_HOME", dir: ".codex" } };
    case CliName.Grok: return { ...fromDescriptor(HarnessId.Grok), env: LOGIN_CACHE, homeDirs: [[".local", "bin"], [".grok", "bin"]] };
    case CliName.Antigravity: return { ...fromDescriptor(HarnessId.Antigravity), env: [...LOGIN_CACHE, "GEMINI_DIR", "ANTIGRAVITY_CLI_DIR"], homeDirs: [[".gemini", "bin"], [".local", "bin"]] };
    case CliName.OpenCode: return { ...fromDescriptor(HarnessId.OpenCode), env: [...LOGIN_CACHE, "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR"], homeDirs: [[".opencode", "bin"], [".local", "bin"]] };
    case CliName.Pi: return { executable: "pi", windowsNames: ["pi.cmd", "pi.exe"], env: [...LOGIN_CACHE, "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"], homeDirs: [[".local", "bin"]] };
  }
};

function fromDescriptor(id: HarnessId): Pick<CliSpec, "executable" | "windowsNames"> {
  const { executable, windowsNames } = descriptorOf(id);
  return { executable, windowsNames };
}

export type CliRuntimeOptions = {
  /** The environment to read. Default: the process's, with a PATH rebuilt from the registry when a Windows engine has none. */
  readonly source?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
};

/**
 * The one place that finds a vendor CLI and builds its environment. It is read at run time, never captured at build
 * time: the desktop engine starts without a PATH, so a Windows PATH is rebuilt from the registry and the installers'
 * own folders are searched too. The environment is an allow list (runtime variables, the CLI's profile folders); an API
 * key or token in `source` is never copied.
 */
export function cliRuntime(name: CliName, options: CliRuntimeOptions = {}): CliRuntime {
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const source = options.source ?? processWindowsEnvironment();
  const spec = specOf(name);
  const given = windows ? Object.fromEntries(Object.entries(source).map(([key, value]) => [key.toUpperCase(), value])) : source;
  const env = cliEnvironment(null, { names: [...RUNTIME, ...spec.env], source: given });
  const home = env.USERPROFILE ?? env.HOME ?? homedir();
  env.HOME ??= home;
  if (windows) env.USERPROFILE ??= home;
  if (spec.profile !== undefined) env[spec.profile.name] ??= join(home, spec.profile.dir);
  const dirs = spec.homeDirs.map((parts) => join(home, ...parts));
  dirs.push(...(windows
    ? [join(env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"), join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Microsoft", "WinGet", "Links")]
    : ["/usr/local/bin", "/opt/homebrew/bin"]));
  const delimiter = windows ? ";" : ":";
  const path = [...(env.PATH ?? "").split(delimiter), ...dirs].filter(Boolean).join(delimiter);
  env.PATH = path;
  const executable = resolveExecutable({ executable: spec.executable, windowsNames: spec.windowsNames }, path, platform);
  if (executable === null) return { command: null, env };
  try {
    const launch = launchable(executable, []);
    return { command: [launch.command, ...launch.args], env };
  } catch {
    return { command: [executable], env };
  }
}

/** The first of `names` found in the runtime's PATH, for a helper program a CLI needs (Pi's `rg`). */
export function whichIn(names: readonly string[], path: string, platform: NodeJS.Platform = process.platform): string | null {
  for (const name of names) {
    const found = resolveExecutable({ executable: name, windowsNames: [`${name}.exe`, `${name}.cmd`] }, path, platform);
    if (found !== null) return found;
  }
  return null;
}
