import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { syncCall } from "@agent-harness/core/SyncCalls";

export type UserEnvSource = Readonly<Record<string, string | undefined>>;

/** Variables that never reach a git child: harness internals, cloud and forge credentials. */
const BLOCKED: readonly RegExp[] = [
  /^AGENT_HARNESS_/i, /^AWS_/i, /^AZURE_/i, /^GCP_/i, /^GOOGLE_APPLICATION_CREDENTIALS$/i, /^ANTHROPIC_/i, /^OPENAI_/i, /^OPENROUTER_/i,
  /^GITHUB_/i, /^GH_/i, /^GITLAB_/i, /^NPM_CONFIG_/i, /^DATABASE_URL$/i,
  /_TOKEN$/i, /_KEY$/i, /_SECRET$/i, /_PASSWORD$/i, /_PASSWD$/i, /_PAT$/i, /_CREDENTIALS?$/i, /^(?:TOKEN|SECRET|PASSWORD|API_KEY)$/i,
];

/** Flags that make git, the credential manager and gh fail fast instead of waiting for a prompt nobody can answer. */
export const NO_PROMPT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1" } as const;

const SYSTEM_KEY = String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`;
const USER_KEY = String.raw`HKCU\Environment`;
const VOLATILE_KEY = String.raw`HKCU\Volatile Environment`;

export type RegistryReader = (key: string) => Record<string, string>;

export interface IUserEnvOptions {
  readonly source?: UserEnvSource;
  readonly platform?: NodeJS.Platform;
  readonly readRegistry?: RegistryReader;
  readonly home?: string;
}

const lookup = (env: UserEnvSource, name: string): string | undefined => {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) if (key.toLowerCase() === wanted && value !== undefined && value !== "") return value;
  return undefined;
};

export function parseRegistryQuery(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s+(.+?)\s{2,}REG_(?:EXPAND_)?SZ\s{2,}(.*)$/.exec(line) ?? /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/.exec(line);
    if (match !== null) out[match[1] as string] = (match[2] as string).trim();
  }
  return out;
}

function queryRegistry(key: string, systemRoot: string): Record<string, string> {
  try {
    const done = syncCall("reg query", () => spawnSync(join(systemRoot, "System32", "reg.exe"), ["query", key], { windowsHide: true, encoding: "utf8", timeout: 5_000, env: { SystemRoot: systemRoot } }));
    return done.status === 0 && typeof done.stdout === "string" ? parseRegistryQuery(done.stdout) : {};
  } catch {
    return {};
  }
}

const expand = (value: string, known: UserEnvSource): string => value.replace(/%([^%]+)%/g, (whole, name: string) => lookup(known, name) ?? whole);

/** Fills what a wiped sidecar lacks (Path, profile folders) from the registry; keeps values already present. */
function reconstruct(source: UserEnvSource, options: IUserEnvOptions): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) if (value !== undefined) merged[name] = value;
  const fill = (name: string, value: string | undefined): void => {
    if (value !== undefined && value !== "" && lookup(merged, name) === undefined) merged[name] = value;
  };
  const systemRoot = lookup(source, "SystemRoot") ?? lookup(source, "windir") ?? "C:\\Windows";
  const read = options.readRegistry ?? ((key: string) => queryRegistry(key, systemRoot));
  fill("SystemRoot", systemRoot);
  fill("windir", systemRoot);
  for (const [name, value] of Object.entries(read(VOLATILE_KEY))) fill(name, value);
  const machine = read(SYSTEM_KEY);
  const user = read(USER_KEY);
  for (const [name, value] of Object.entries({ ...machine, ...user })) if (name.toLowerCase() !== "path") fill(name, expand(value, merged));
  if (lookup(merged, "Path") === undefined) {
    const paths = [lookup(machine, "Path"), lookup(user, "Path")].filter((entry): entry is string => entry !== undefined).map((entry) => expand(entry, merged));
    const system32 = join(systemRoot, "System32");
    merged["Path"] = [system32, systemRoot, join(system32, "Wbem"), ...paths].join(";");
  }
  const home = options.home ?? homedir();
  fill("USERPROFILE", home);
  fill("HOME", lookup(merged, "USERPROFILE") ?? home);
  fill("APPDATA", join(lookup(merged, "USERPROFILE") ?? home, "AppData", "Roaming"));
  fill("LOCALAPPDATA", join(lookup(merged, "USERPROFILE") ?? home, "AppData", "Local"));
  return merged;
}

let cached: Record<string, string> | undefined;

/** The person's own non-secret OS environment, plus flags that turn every interactive prompt off. Safe to hand to a git or gh child. */
export function userEnvironment(options: IUserEnvOptions = {}): Record<string, string> {
  const platform = options.platform ?? process.platform;
  const custom = options.source !== undefined || options.readRegistry !== undefined;
  let base: Record<string, string>;
  if (platform !== "win32") {
    base = {};
    for (const [name, value] of Object.entries(options.source ?? process.env)) if (value !== undefined) base[name] = value;
  } else if (!custom && cached !== undefined) {
    base = cached;
  } else {
    base = reconstruct(options.source ?? process.env, options);
    if (!custom) cached = base;
  }
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) if (!BLOCKED.some((pattern) => pattern.test(name))) out[name] = value;
  return { ...out, ...NO_PROMPT_ENV };
}
