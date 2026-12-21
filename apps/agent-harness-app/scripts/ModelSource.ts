import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readModelFiles } from "../../../packages/core/src/models/File";

export const MODEL_PROFILE_ENV = "AGENT_HARNESS_MODEL_PROFILE";
const FILE_ENV = { "model_labs.yaml": "AGENT_HARNESS_MODEL_LABS", "model_providers.yaml": "AGENT_HARNESS_MODEL_PROVIDERS" } as const;
export const DEV_AWS_ENV = "AGENT_HARNESS_DEV_AWS_PROFILE";
export const DEFAULT_AGENT_MODEL_ENV = "AGENT_HARNESS_DEFAULT_AGENT_MODEL";

function profileName(env: Readonly<Record<string, string | undefined>>): string | null {
  const profile = env[MODEL_PROFILE_ENV];
  if (profile === undefined || profile === "") return null;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new Error(`${MODEL_PROFILE_ENV} is not a profile name: ${profile}`);
  return profile;
}

export function modelSource(root: string, name: keyof typeof FILE_ENV, env: Readonly<Record<string, string | undefined>>): string {
  const chosen = env[FILE_ENV[name]];
  if (chosen !== undefined && chosen !== "") {
    if (!existsSync(chosen)) throw new Error(`model file not found: ${chosen}`);
    return chosen;
  }
  const profile = profileName(env);
  if (profile !== null) {
    const file = join(root, "config", "profiles", profile, name);
    if (!existsSync(file)) throw new Error(`model profile file not found: ${file}`);
    return file;
  }
  return join(root, "config", name);
}

/** Optional per-profile default agent model from `config/profiles/<name>/profile.yaml`, verified against the profile's offerings. */
export function profileDefaultModel(root: string, env: Readonly<Record<string, string | undefined>>): string | null {
  if ((env[FILE_ENV["model_providers.yaml"]] ?? "") !== "" || (env[FILE_ENV["model_labs.yaml"]] ?? "") !== "") return null;
  const profile = profileName(env);
  if (profile === null) return null;
  const metaPath = join(root, "config", "profiles", profile, "profile.yaml");
  if (!existsSync(metaPath)) return null;
  const parsed = Bun.YAML.parse(readFileSync(metaPath, "utf8")) as Record<string, unknown> | null;
  const model = parsed?.["default_model"];
  if (model === undefined || model === null) return null;
  if (typeof model !== "string" || model.trim() === "") {
    throw new Error(`${metaPath}: default_model must be a non-empty model address`);
  }
  const address = model.trim();
  const files = readModelFiles({
    labs: modelSource(root, "model_labs.yaml", env),
    providers: modelSource(root, "model_providers.yaml", env),
    user: null,
  });
  const offerings = files.providerModels.map((item) => `${item.providerId}:${item.id}`);
  if (!offerings.includes(address)) {
    throw new Error(`${metaPath}: default_model '${address}' is not an offering of profile '${profile}' (has: ${offerings.join(", ") || "none"})`);
  }
  return address;
}

export function defaultAgentModelEnv(root: string, env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const model = profileDefaultModel(root, env);
  return model === null ? {} : { [DEFAULT_AGENT_MODEL_ENV]: model };
}

export const DEV_PORT_ENV = "AGENT_HARNESS_DEV_PORT";

export function devPortEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const port = env[DEV_PORT_ENV];
  return port !== undefined && /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535 ? { [DEV_PORT_ENV]: String(Number(port)) } : {};
}

export function devAwsEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const profile = env[DEV_AWS_ENV];
  if (profile === undefined || profile === "") return {};
  return { [DEV_AWS_ENV]: profile, USERPROFILE: env["USERPROFILE"] ?? "" };
}
