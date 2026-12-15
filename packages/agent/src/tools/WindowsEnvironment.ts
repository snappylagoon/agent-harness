import { spawnSync } from "node:child_process";
import { join } from "node:path";

/**
 * The environment a shell needs on Windows when the process that runs it was started with almost none.
 *
 * The managed desktop launches the engine with `SystemRoot` and the `AGENT_HARNESS_*` values only (`managed_engine.rs`): no `PATH`, no `ComSpec`,
 * no `USERPROFILE`. A bare `cmd.exe` or `powershell` cannot be found then, and a command that did start would find no `git`, `bun` or `node`.
 * Nothing may be installed on the machine for the shell to work, so the missing values are rebuilt from what Windows itself keeps: the
 * `SystemRoot` of the process (the OS-owned folder), and the registry's machine, user and volatile environment (what any new process gets from Explorer).
 * Only what is missing is filled; a process with a `PATH` is left exactly as it is.
 */

export type Environment = Readonly<Record<string, string | undefined>>;

const SYSTEM_KEY = String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`;
const USER_KEY = String.raw`HKCU\Environment`;
const VOLATILE_KEY = String.raw`HKCU\Volatile Environment`;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";

/** The value of `name`, whatever its case (Windows names are case-blind). */
export function envValue(env: Environment, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted && value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

/** The Windows folder of `env`: `SystemRoot`, else `windir`, else the usual place. */
export function windowsSystemRoot(env: Environment = process.env): string {
  return envValue(env, "SystemRoot") ?? envValue(env, "windir") ?? "C:\\Windows";
}

/** The entries `reg query` printed: `    Name    REG_EXPAND_SZ    value`. */
export function parseRegQuery(text: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+(.+?)\s{2,}REG_(?:EXPAND_)?SZ\s{2,}(.*)$/.exec(line) ?? /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (match !== null) {
      entries[match[1] as string] = (match[2] as string).trim();
    }
  }
  return entries;
}

/** `%NAME%` replaced from `known` (case-blind); an unknown name is left as written. */
export function expandVariables(value: string, known: Environment): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => envValue(known, name) ?? whole);
}

function readKey(key: string, system32: string, systemRoot: string): Record<string, string> {
  try {
    const result = spawnSync(join(system32, "reg.exe"), ["query", key], { windowsHide: true, encoding: "utf8", timeout: 5_000, env: { SystemRoot: systemRoot } });
    return result.status === 0 && typeof result.stdout === "string" ? parseRegQuery(result.stdout) : {};
  } catch {
    return {};
  }
}

/**
 * `source` with what a shell needs filled in when `source` has no `PATH`; the same object when it has one.
 * `readRegistry` is the three registry keys by name (a test passes its own).
 */
export function completeWindowsEnvironment(source: Environment, readRegistry?: (key: string) => Record<string, string>): Environment {
  if (envValue(source, "Path") !== undefined) {
    return source;
  }
  const systemRoot = windowsSystemRoot(source);
  const system32 = join(systemRoot, "System32");
  const read = readRegistry ?? ((key: string) => readKey(key, system32, systemRoot));
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined) {
      merged[name] = value;
    }
  }
  const fill = (name: string, value: string | undefined): void => {
    if (value !== undefined && value !== "" && envValue(merged, name) === undefined) {
      merged[name] = value;
    }
  };
  fill("SystemRoot", systemRoot);
  fill("windir", systemRoot);
  // user profile values first (the other keys name them), then the machine's and the user's own
  for (const [name, value] of Object.entries(read(VOLATILE_KEY))) {
    fill(name, value);
  }
  const machine = read(SYSTEM_KEY);
  const user = read(USER_KEY);
  for (const [name, value] of Object.entries({ ...machine, ...user })) {
    if (name.toLowerCase() !== "path") {
      fill(name, expandVariables(value, merged));
    }
  }
  const paths = [envValue(machine, "Path"), envValue(user, "Path")].filter((entry): entry is string => entry !== undefined).map((entry) => expandVariables(entry, merged));
  // the OS folders are on the PATH even when the registry could not be read
  const floor = [system32, systemRoot, join(system32, "Wbem"), join(system32, "WindowsPowerShell", "v1.0")];
  merged["Path"] = [...floor, ...paths].join(";");
  fill("ComSpec", join(system32, "cmd.exe"));
  fill("PATHEXT", DEFAULT_PATHEXT);
  return merged;
}

let cached: Environment | undefined;

/** The environment of this process, completed once (see the top of this file). */
export function processWindowsEnvironment(): Environment {
  if (process.platform !== "win32") {
    return process.env;
  }
  // a changed process.env (a test, a caller that set a PATH) is looked at again; only a completed copy is kept
  if (envValue(process.env, "Path") !== undefined) {
    return process.env;
  }
  cached ??= completeWindowsEnvironment(process.env);
  return cached;
}
