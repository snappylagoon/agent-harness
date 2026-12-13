import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { UsageError } from "./Args";
import type { ConfigFile } from "./Settings";

type Env = Readonly<Record<string, string | undefined>>;

/** The config file: `AGENT_HARNESS_CONFIG`, else the OS config folder (`%APPDATA%`, `~/Library/Application Support`, `$XDG_CONFIG_HOME` or `~/.config`). */
export function configPath(env: Env, platform: string): string {
  const explicit = env["AGENT_HARNESS_CONFIG"];
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }
  const home = env["HOME"] ?? env["USERPROFILE"] ?? homedir();
  if (platform === "win32") {
    return join(env["APPDATA"] ?? join(home, "AppData", "Roaming"), "agent-harness", "config.json");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "agent-harness", "config.json");
  }
  return join(env["XDG_CONFIG_HOME"] ?? join(home, ".config"), "agent-harness", "config.json");
}

/** The file's content; no file is an empty config, a broken one a usage error that names the file. */
export function readConfig(path: string): ConfigFile {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as ConfigFile;
  } catch (error) {
    throw new UsageError(`the config file ${path} is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}

export function writeConfig(path: string, config: ConfigFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
