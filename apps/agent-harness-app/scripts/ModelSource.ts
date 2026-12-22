import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readModelFiles } from "../../../packages/core/src/models/File";
import { OPERATIONS } from "../../../packages/core/src/operations/Names";

export const MODEL_PROFILE_ENV = "AGENT_HARNESS_MODEL_PROFILE";
export const LOCAL_MODULE_PREFIX = "@local/";
const FILE_ENV = { "model_labs.yaml": "AGENT_HARNESS_MODEL_LABS", "model_providers.yaml": "AGENT_HARNESS_MODEL_PROVIDERS" } as const;
export const DEV_AWS_ENV = "AGENT_HARNESS_DEV_AWS_PROFILE";
export const DEFAULT_AGENT_MODEL_ENV = "AGENT_HARNESS_DEFAULT_AGENT_MODEL";
export const OPERATION_MODELS_ENV = "AGENT_HARNESS_OPERATION_MODELS";

function profileName(env: Readonly<Record<string, string | undefined>>): string | null {
  const profile = env[MODEL_PROFILE_ENV];
  if (profile === undefined || profile === "") return null;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new Error(`${MODEL_PROFILE_ENV} is not a profile name: ${profile}`);
  return profile;
}

/** `local/profiles/<profile>` when it exists, else `config/profiles/<profile>` when it exists, else null. */
function profileDir(root: string, profile: string): string | null {
  const local = join(root, "local", "profiles", profile);
  if (existsSync(local)) return local;
  const shipped = join(root, "config", "profiles", profile);
  return existsSync(shipped) ? shipped : null;
}

export function modelSource(root: string, name: keyof typeof FILE_ENV, env: Readonly<Record<string, string | undefined>>): string {
  const chosen = env[FILE_ENV[name]];
  if (chosen !== undefined && chosen !== "") {
    if (!existsSync(chosen)) throw new Error(`model file not found: ${chosen}`);
    return chosen;
  }
  const profile = profileName(env);
  if (profile !== null) {
    const file = join(profileDir(root, profile) ?? join(root, "config", "profiles", profile), name);
    if (!existsSync(file)) throw new Error(`model profile file not found: ${file}`);
    return file;
  }
  return join(root, "config", name);
}

/**
 * The profile's `plugins.yaml` (rows added to the desktop plugin list), or null.
 * A local profile row `@local/<name>/<File>` needs `local/profiles/<name>/modules/<File>.ts`.
 */
export function profilePluginsSource(root: string, env: Readonly<Record<string, string | undefined>>): string | null {
  const profile = profileName(env);
  if (profile === null) return null;
  const dir = profileDir(root, profile);
  if (dir === null) return null;
  const file = join(dir, "plugins.yaml");
  if (!existsSync(file)) return null;
  if (dir !== join(root, "local", "profiles", profile)) return file;
  const parsed = Bun.YAML.parse(readFileSync(file, "utf8")) as { plugins?: unknown } | null;
  const rows = Array.isArray(parsed?.plugins) ? (parsed.plugins as unknown[]) : [];
  for (const row of rows) {
    const module = typeof row === "string" ? row : (row as { module?: unknown } | null)?.module;
    if (typeof module !== "string" || !module.startsWith(LOCAL_MODULE_PREFIX)) continue;
    const [name, ...rest] = module.slice(LOCAL_MODULE_PREFIX.length).split("/");
    const fileName = rest.join("/");
    if (name === undefined || fileName === "" || !existsSync(join(root, "local", "profiles", name, "modules", `${fileName}.ts`))) {
      throw new Error(`local module not found: ${fileName}`);
    }
  }
  return file;
}

/** Optional per-profile default agent model from `config/profiles/<name>/profile.yaml`, verified against the profile's offerings. */
export function profileDefaultModel(root: string, env: Readonly<Record<string, string | undefined>>): string | null {
  if ((env[FILE_ENV["model_providers.yaml"]] ?? "") !== "" || (env[FILE_ENV["model_labs.yaml"]] ?? "") !== "") return null;
  const profile = profileName(env);
  if (profile === null) return null;
  const dir = profileDir(root, profile);
  if (dir === null) return null;
  const metaPath = join(dir, "profile.yaml");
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

/**
 * Optional per-profile `operation_models` (operation id -> model address) from `profile.yaml`, each address verified against the profile's offerings.
 * Refuses a non-map value, an unknown operation id and an address that is not an offering. Returns null when the profile sets none.
 */
export function profileOperationModels(root: string, env: Readonly<Record<string, string | undefined>>): Record<string, string> | null {
  if ((env[FILE_ENV["model_providers.yaml"]] ?? "") !== "" || (env[FILE_ENV["model_labs.yaml"]] ?? "") !== "") return null;
  const profile = profileName(env);
  if (profile === null) return null;
  const dir = profileDir(root, profile);
  if (dir === null) return null;
  const metaPath = join(dir, "profile.yaml");
  if (!existsSync(metaPath)) return null;
  const parsed = Bun.YAML.parse(readFileSync(metaPath, "utf8")) as Record<string, unknown> | null;
  const value = parsed?.["operation_models"];
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${metaPath}: operation_models must be a map of operation id to model address`);
  }
  const files = readModelFiles({
    labs: modelSource(root, "model_labs.yaml", env),
    providers: modelSource(root, "model_providers.yaml", env),
    user: null,
  });
  const offerings = files.providerModels.map((item) => `${item.providerId}:${item.id}`);
  const result: Record<string, string> = {};
  for (const [id, model] of Object.entries(value)) {
    if (!(id in OPERATIONS)) {
      throw new Error(`${metaPath}: operation_models has unknown operation '${id}' (known: ${Object.keys(OPERATIONS).join(", ")})`);
    }
    if (typeof model !== "string" || model.trim() === "") {
      throw new Error(`${metaPath}: operation_models['${id}'] must be a non-empty model address`);
    }
    const address = model.trim();
    if (!offerings.includes(address)) {
      throw new Error(`${metaPath}: operation_models['${id}'] '${address}' is not an offering of profile '${profile}' (has: ${offerings.join(", ") || "none"})`);
    }
    result[id] = address;
  }
  return Object.keys(result).length === 0 ? null : result;
}

export function operationModelsEnv(root: string, env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const models = profileOperationModels(root, env);
  return models === null ? {} : { [OPERATION_MODELS_ENV]: JSON.stringify(models) };
}
