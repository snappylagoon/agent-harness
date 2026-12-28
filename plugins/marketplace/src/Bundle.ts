import { AgentScope, parseAgentYaml } from "@agent-harness/plugin-sdk";
import type { AgentParsed } from "@agent-harness/plugin-sdk";
import { UserPromptOrigin } from "@agent-harness/plugin-sdk";
import type { IUserPromptEntry } from "@agent-harness/plugin-sdk";
import { getMarketplaceBindings } from "./HostBindings";
import { parseUserPromptFile, userPromptPaths } from "./HostBindings";
import { readSkillFolder, skillFolders } from "./HostBindings";
import type { AiSkill } from "@agent-harness/plugin-sdk";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";


export const BUNDLE_MANIFESTS = [join(".claude-plugin", "plugin.json"), join(".codex-plugin", "plugin.json")] as const;

export function manifestOf(folder: string): string | null {
  const found = BUNDLE_MANIFESTS.find((one) => existsSync(join(folder, one)));
  return found === undefined ? null : join(folder, found);
}

export const BUNDLE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export class BundleRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "BundleRefused";
  }
}

const paths = z.union([z.string(), z.array(z.string())]).optional();

const ManifestSchema = z.looseObject({
  name: z.string().regex(BUNDLE_NAME, "a lowercase name of words joined by hyphens"),
  version: z.string().min(1).optional(),
  description: z.string().optional(),
  skills: paths,
  prompts: paths,
  commands: paths,
  agents: z.unknown().optional(),
  hooks: z.unknown().optional(),
  mcpServers: z.unknown().optional(),
});

export interface IBundleManifest {
  readonly name: string;
  readonly version: string | null;
  readonly description: string;
  readonly skills: readonly string[];
  readonly prompts: readonly string[];
  readonly commands: readonly string[];
  readonly agents: readonly string[];
}

export interface IBundleWarning {
  readonly path: string;
  readonly message: string;
}

function insideOf(folder: string, given: string, manifest: string): string {
  const target = resolve(folder, given);
  const out = relative(resolve(folder), target);
  if (isAbsolute(given) || out === ".." || out.startsWith(`..${sep}`) || out === "") {
    throw new BundleRefused(manifest, `"${given}" is not a folder inside the bundle`);
  }
  return target;
}

export function readManifest(folder: string): IBundleManifest {
  const path = manifestOf(folder);
  if (path === null) {
    throw new BundleRefused(join(folder, BUNDLE_MANIFESTS[0]), "there is no .claude-plugin/plugin.json or .codex-plugin/plugin.json: this folder is not a bundle");
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new BundleRefused(path, `not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const made = ManifestSchema.safeParse(json);
  if (!made.success) {
    throw new BundleRefused(path, made.error.issues.map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`).join("; "));
  }
  const list = (given: unknown, fallback: string): string[] => {
    const names = typeof given === "string" ? [given] : Array.isArray(given) && given.every((one) => typeof one === "string") ? (given as string[]) : given === undefined ? (existsSync(join(folder, fallback)) ? [fallback] : []) : [];
    return names.map((one) => insideOf(folder, one, path));
  };
  const promptDirs = [...new Set([...list(made.data.prompts, "prompts"), ...list(made.data.commands, "commands")])];
  return {
    name: made.data.name,
    version: made.data.version ?? null,
    description: made.data.description ?? "",
    skills: list(made.data.skills, "skills"),
    prompts: promptDirs,
    commands: promptDirs,
    agents: list(made.data.agents, "agents"),
  };
}

export interface IBundleAgent {
  readonly id: string;
  readonly path: string;
  readonly parsed: AgentParsed;
}

function agentsOf(bundle: string, targets: readonly string[], warnings: IBundleWarning[]): IBundleAgent[] {
  const files: string[] = [];
  const notAgent = (path: string): void => {
    warnings.push({ path, message: `${path}: not loaded: an agent here is a ${getMarketplaceBindings().AGENT_FILE_SUFFIX} file (docs/AGENTS.md)` });
  };
  for (const target of targets) {
    if (!existsSync(target)) {
      warnings.push({ path: target, message: `${target}: the agents path is not in the bundle` });
    } else if (statSync(target).isDirectory()) {
      for (const name of readdirSync(target).sort()) {
        if (name.endsWith(getMarketplaceBindings().AGENT_FILE_SUFFIX)) {
          files.push(join(target, name));
        } else if (statSync(join(target, name)).isFile()) {
          notAgent(join(target, name));
        }
      }
    } else if (target.endsWith(getMarketplaceBindings().AGENT_FILE_SUFFIX)) {
      files.push(target);
    } else {
      notAgent(target);
    }
  }
  const found: IBundleAgent[] = [];
  for (const path of [...new Set(files)]) {
    const parsed = parseAgentYaml(readFileSync(path, "utf8"), AgentScope.Bundle);
    if (!parsed.ok) {
      warnings.push({ path, message: `${path}: agent not loaded: ${parsed.errors.map((one) => (one.path === "" ? one.message : `${one.path}: ${one.message}`)).join("; ")}` });
      continue;
    }
    const id = `${bundle}:${parsed.definition.agent}`;
    const first = found.find((one) => one.id === id);
    if (first !== undefined) {
      warnings.push({ path, message: `${path}: agent not loaded: ${id} is already defined by ${first.path}` });
      continue;
    }
    found.push({ id, path, parsed });
  }
  return found;
}

export interface IBundle {
  readonly folder: string;
  readonly manifest: IBundleManifest;
  readonly skills: readonly AiSkill[];
  readonly prompts: readonly { readonly name: string; readonly entry: IUserPromptEntry }[];
  readonly commands: readonly { readonly name: string; readonly entry: IUserPromptEntry }[];
  readonly agents: readonly IBundleAgent[];
  readonly mcpServers: Readonly<Record<string, unknown>>;
  readonly warnings: readonly IBundleWarning[];
}

function serversIn(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const inner = (value as Record<string, unknown>)["mcpServers"];
  const map = typeof inner === "object" && inner !== null && !Array.isArray(inner) ? inner : value;
  return map as Record<string, unknown>;
}

function mcpServersOf(folder: string, manifestPath: string, raw: Record<string, unknown>, warnings: IBundleWarning[]): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  const sources: [string, unknown][] = [];
  const declared = raw["mcpServers"];
  if (typeof declared === "string") {
    try {
      sources.push([declared, JSON.parse(readFileSync(insideOf(folder, declared, manifestPath), "utf8"))]);
    } catch (error) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: mcpServers "${declared}" could not be read: ${error instanceof Error ? error.message : String(error)}` });
    }
  } else if (declared !== undefined) {
    sources.push(["mcpServers", declared]);
  }
  const own = join(folder, ".mcp.json");
  if (existsSync(own)) {
    try {
      sources.push([".mcp.json", JSON.parse(readFileSync(own, "utf8"))]);
    } catch (error) {
      warnings.push({ path: own, message: `${own}: not valid JSON: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  for (const [where, value] of sources) {
    const map = serversIn(value);
    if (map === null) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: ${where} is not a map of servers` });
      continue;
    }
    Object.assign(found, map);
  }
  return found;
}

export function readBundle(folder: string): IBundle {
  const manifest = readManifest(folder);
  const warnings: IBundleWarning[] = [];
  const manifestPath = manifestOf(folder) ?? join(folder, BUNDLE_MANIFESTS[0]);
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  if (raw["agents"] !== undefined && typeof raw["agents"] !== "string" && !(Array.isArray(raw["agents"]) && raw["agents"].every((one) => typeof one === "string"))) {
    warnings.push({ path: manifestPath, message: `${manifestPath}: "agents" is not loaded: it is a path or a list of paths inside the bundle (docs/MARKETPLACE.md)` });
  }
  for (const key of ["hooks", "apps"]) {
    if (raw[key] !== undefined) {
      warnings.push({ path: manifestPath, message: `${manifestPath}: "${key}" is not loaded: a bundle here ships skills and commands (docs/MARKETPLACE.md)` });
    }
  }
  for (const own of ["hooks", ".app.json"]) {
    if (existsSync(join(folder, own))) {
      warnings.push({ path: join(folder, own), message: `${join(folder, own)}: not loaded: a bundle here ships skills and commands (docs/MARKETPLACE.md)` });
    }
  }
  const skills: AiSkill[] = [];
  for (const directory of manifest.skills) {
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      continue;
    }
    for (const skillFolder of skillFolders(directory)) {
      try {
        const read = readSkillFolder(skillFolder);
        skills.push(read.skill);
        warnings.push(...read.warnings);
      } catch (error) {
        warnings.push({ path: skillFolder, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const prompts: { name: string; entry: IUserPromptEntry }[] = [];
  for (const directory of manifest.prompts) {
    for (const found of userPromptPaths(directory)) {
      if (found.base.startsWith("_")) {
        continue;
      }
      try {
        const file = parseUserPromptFile(readFileSync(found.path, "utf8"), found.path, found.namespace, found.base, UserPromptOrigin.Plugin);
        prompts.push({ name: `${manifest.name}:${file.name}`, entry: file.entry });
      } catch (error) {
        warnings.push({ path: found.path, message: error instanceof getMarketplaceBindings().UserPromptRefused ? error.message : `${found.path}: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }
  return { folder, manifest, skills, prompts, commands: prompts, agents: agentsOf(manifest.name, manifest.agents, warnings), mcpServers: mcpServersOf(folder, manifestPath, raw, warnings), warnings };
}

export interface IBundleContents {
  readonly name: string;
  readonly version: string | null;
  readonly skills: number;
  readonly commands: number;
  readonly scripts: readonly string[];
  readonly hooks: boolean;
  readonly mcp: boolean;
  readonly apps: boolean;
  readonly agents: readonly IBundleAgentSummary[];
}

export interface IBundleAgentSummary {
  readonly name: string;
  readonly description: string;
  readonly skills: readonly string[];
  readonly mcp: readonly string[];
  readonly instructions: string;
}

const INSTRUCTIONS_SHOWN = 400;

const DATA_EXTENSIONS = new Set([".md", ".json", ".txt", ".yaml", ".yml", ".csv", ".png", ".svg", ".jpg", ".jpeg", ".gif"]);
const SCRIPT_LIMIT = 50;

function filesUnder(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === ".git" || entry.name === "node_modules" || lstatSync(path).isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(path);
      } else {
        found.push(relative(root, path).split(sep).join("/"));
      }
    }
  };
  walk(root);
  return found.sort();
}

export function bundleContents(folder: string): IBundleContents {
  const manifest = readManifest(folder);
  const read = readBundle(folder);
  const scripts = filesUnder(folder).filter((file) => {
    const dot = file.lastIndexOf(".");
    const extension = dot === -1 ? "" : file.slice(dot).toLowerCase();
    return !file.startsWith(".claude-plugin/") && !file.startsWith(".codex-plugin/") && (!DATA_EXTENSIONS.has(extension) || /(^|\/)(scripts|bin)\//.test(file));
  });
  const raw = JSON.parse(readFileSync(manifestOf(folder) ?? "", "utf8")) as Record<string, unknown>;
  return {
    name: manifest.name,
    version: manifest.version,
    skills: read.skills.length,
    commands: read.commands.length,
    scripts: scripts.slice(0, SCRIPT_LIMIT),
    hooks: raw["hooks"] !== undefined || existsSync(join(folder, "hooks")),
    mcp: raw["mcpServers"] !== undefined || existsSync(join(folder, ".mcp.json")),
    apps: raw["apps"] !== undefined || existsSync(join(folder, ".app.json")),
    agents: read.agents.map((one) => {
      const definition = one.parsed.definition;
      return {
        name: definition.agent,
        description: definition.description,
        skills: (definition.skills ?? []).map((skill) => (typeof skill === "string" ? skill : skill.name)),
        mcp: [...(definition.mcp ?? [])],
        instructions: (definition.instructions ?? "").slice(0, INSTRUCTIONS_SHOWN),
      };
    }),
  };
}

export function bundleFolders(directory: string): string[] {
  const root = resolve(directory);
  if (manifestOf(root) !== null) {
    return [root];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && manifestOf(join(root, entry.name)) !== null)
    .map((entry) => join(root, entry.name))
    .sort();
}
