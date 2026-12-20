import { readFileSync } from "node:fs";

import { UsageError } from "./Args";
import type { Flags } from "./Args";

export type Profile = {
  readonly url?: string;
  readonly token?: string;
  readonly tokenEnv?: string;
  readonly local?: LocalSettings;
};

export type LocalSettings = {
  readonly plugins?: string;
  readonly agentModel?: string;
  readonly files?: string;
  readonly tenant?: string;
};

export type ConfigFile = { readonly defaultProfile?: string; readonly profiles?: Readonly<Record<string, Profile>> };

export type Settings = {
  readonly mode: "remote" | "local" | "none";
  readonly profile: string | null;
  readonly url: string | null;
  readonly token: string | null;
  readonly tokenSource: string | null;
  readonly local: LocalSettings;
  readonly verbose: boolean;
};

type Env = Readonly<Record<string, string | undefined>>;

const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value);

function pick<K extends keyof LocalSettings>(key: K, value: string | undefined): Partial<LocalSettings> {
  return value === undefined ? {} : { [key]: value };
}

function tokenFromFile(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new UsageError(`cannot read the --token-file ${path}`);
  }
  const token = (text.split(/\r?\n/)[0] ?? "").trim();
  if (token === "") {
    throw new UsageError(`the --token-file ${path} is empty`);
  }
  return token;
}

export function resolveSettings(flags: Flags, env: Env, file: ConfigFile, stdinToken?: string): Settings {
  const profileName = flags.string("profile") ?? nonEmpty(env["AGENT_HARNESS_PROFILE"]) ?? file.defaultProfile ?? null;
  const profile: Profile = (profileName === null ? undefined : file.profiles?.[profileName]) ?? {};
  const url = flags.string("url") ?? nonEmpty(env["AGENT_HARNESS_URL"]) ?? profile.url ?? null;
  const candidates: readonly (readonly [string | undefined, string])[] = [
    [flags.string("token"), "--token"],
    [stdinToken, "--token-stdin"],
    [flags.string("token-file") === undefined ? undefined : tokenFromFile(flags.string("token-file")!), "--token-file"],
    [nonEmpty(env["AGENT_HARNESS_TOKEN"]), "AGENT_HARNESS_TOKEN"],
    [profile.tokenEnv === undefined ? undefined : nonEmpty(env[profile.tokenEnv]), `${profile.tokenEnv ?? ""} (profile ${profileName ?? ""})`],
    [nonEmpty(profile.token), `profile ${profileName ?? ""}`],
  ];
  const found = candidates.find(([value]) => value !== undefined);
  const local: LocalSettings = {
    ...profile.local,
    ...pick("plugins", flags.string("plugins") ?? nonEmpty(env["AGENT_HARNESS_PLUGINS"])),
    ...pick("agentModel", flags.string("agent-model") ?? nonEmpty(env["AGENT_HARNESS_AGENT_MODEL"])),
    ...pick("files", flags.string("files") ?? nonEmpty(env["AGENT_HARNESS_FILES_DIR"])),
    ...pick("tenant", flags.string("tenant") ?? nonEmpty(env["AGENT_HARNESS_TENANT"])),
  };
  const wantsLocal = flags.bool("local") || env["AGENT_HARNESS_LOCAL"] === "1" || (url === null && profile.local !== undefined);
  return {
    mode: wantsLocal ? "local" : url === null ? "none" : "remote",
    profile: profileName,
    url,
    token: found?.[0] ?? null,
    tokenSource: found?.[1] ?? null,
    local,
    verbose: flags.bool("verbose"),
  };
}

export function redactor(secrets: readonly (string | null)[]): (text: string) => string {
  const known = secrets.filter((secret): secret is string => secret !== null && secret.length >= 4);
  return (text) => known.reduce((acc, secret) => acc.split(secret).join("***"), text);
}
