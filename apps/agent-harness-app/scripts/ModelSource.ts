import { existsSync } from "node:fs";
import { join } from "node:path";

export const MODEL_PROFILE_ENV = "AGENT_HARNESS_MODEL_PROFILE";
const FILE_ENV = { "model_labs.yaml": "AGENT_HARNESS_MODEL_LABS", "model_providers.yaml": "AGENT_HARNESS_MODEL_PROVIDERS" } as const;
export const DEV_AWS_ENV = "AGENT_HARNESS_DEV_AWS_PROFILE";

export function modelSource(root: string, name: keyof typeof FILE_ENV, env: Readonly<Record<string, string | undefined>>): string {
  const chosen = env[FILE_ENV[name]];
  if (chosen !== undefined && chosen !== "") {
    if (!existsSync(chosen)) throw new Error(`model file not found: ${chosen}`);
    return chosen;
  }
  const profile = env[MODEL_PROFILE_ENV];
  if (profile !== undefined && profile !== "") {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) throw new Error(`${MODEL_PROFILE_ENV} is not a profile name: ${profile}`);
    const file = join(root, "config", "profiles", profile, name);
    if (!existsSync(file)) throw new Error(`model profile file not found: ${file}`);
    return file;
  }
  return join(root, "config", name);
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
