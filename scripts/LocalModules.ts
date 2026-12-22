import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { LOCAL_MODULE_PREFIX, MODEL_PROFILE_ENV } from "../apps/agent-harness-app/scripts/ModelSource";

/** Key prefix of a local module in the registry: `@local/<profile>/<File>`. */
export { LOCAL_MODULE_PREFIX };
const PROFILE_NAME = /^[a-z0-9][a-z0-9-]*$/;

export interface LocalModule { name: string; file: string; path: string }

const profileDir = (root: string, profile: string): string => join(root, "local", "profiles", profile);

/** The active local profile: the env names a profile whose folder exists under `local/profiles`, else null. */
export function activeLocalProfile(root: string, env: Record<string, string | undefined>): string | null {
  const name = env[MODEL_PROFILE_ENV];
  if (name === undefined || !PROFILE_NAME.test(name)) return null;
  return existsSync(profileDir(root, name)) ? name : null;
}

/** The `.ts` files of `local/profiles/<profile>/modules`, sorted by file name. */
export function findLocalModules(root: string, profile: string): LocalModule[] {
  const dir = join(profileDir(root, profile), "modules");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(file => file.endsWith(".ts"))
    .sort()
    .map(file => ({ name: profile, file: file.slice(0, -3), path: join(dir, file) }));
}

/** The source of the generated registry that replaces the empty stub. */
export function renderLocalModules(modules: LocalModule[]): string {
  const imports = modules.map((m, i) => `import * as m${i} from ${JSON.stringify(m.path.replaceAll("\\", "/"))};`);
  const rows = modules.map((m, i) => `  ${JSON.stringify(`${LOCAL_MODULE_PREFIX}${m.name}/${m.file}`)}: m${i},`);
  return `${imports.join("\n")}\nexport const LOCAL_MODULES: Readonly<Record<string, object>> = {\n${rows.join("\n")}\n};\n`;
}

/** Writes `local/.generated/LocalModules.ts` when the active profile has modules; returns its path or null. */
export function writeGeneratedLocalModules(root: string, env: Record<string, string | undefined>): string | null {
  const profile = activeLocalProfile(root, env);
  if (profile === null) return null;
  const modules = findLocalModules(root, profile);
  if (modules.length === 0) return null;
  const path = join(root, "local", ".generated", "LocalModules.ts");
  const source = renderLocalModules(modules);
  if (!existsSync(path) || readFileSync(path, "utf8") !== source) {
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, source);
  }
  return path;
}

/** A digest of the module files and the plugins.yaml of the active profile; null when none is active. */
export function localDigest(root: string, env: Record<string, string | undefined>): string | null {
  const profile = activeLocalProfile(root, env);
  if (profile === null) return null;
  const hash = createHash("sha256");
  for (const m of findLocalModules(root, profile)) hash.update(`module\0${m.file}\0`).update(readFileSync(m.path)).update("\0");
  const plugins = join(profileDir(root, profile), "plugins.yaml");
  hash.update(existsSync(plugins) ? Buffer.concat([Buffer.from("plugins\0"), readFileSync(plugins)]) : "no-plugins");
  return hash.digest("hex");
}
